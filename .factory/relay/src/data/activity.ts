// The `activity` table's SQL (specs/observability.md): the log's insert, the `GET /api/activity`
// list, the runner's reads and the watchdog's rules and pruning. Every statement is limited by the
// caller's access (`accessWhere`), before any filter, so no filter can reach another repository.
//
// The list runs three passes, as the data-table-filters contract describes: pass 2 is every filter
// but the duration slider and gives the slider its bounds, so they don't move while it is dragged;
// pass 3 adds the slider and gives the rows, the counts, the checkbox facets and the chart. Lists
// are bound as one JSON array and read with `json_each`, so a long list stays one parameter (D1
// allows 100 per query). The fixtures server runs this same SQL on node:sqlite.
import { activityView, and, bucketMs, chartPoints, CHECKBOX_COLUMNS, DEFAULT_SIZE, filterWhere, FLAG_COLUMN, inList, SLIDER_COLUMN } from "../activity-query.ts";
import { all, first } from "../db.ts";
import { ActivityRow, AtRow, BoundsRow, ChartRow, FacetRow, ListedRow, TaskRefRow } from "../schemas/activity.ts";
import type { ActivityQuery } from "../schemas/activity.ts";
import { AnyRow, CountRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import { ACTIVITY_COLUMNS } from "../types/activity.ts";
import type { ActivityList, ActivityMeta, ActivityRecord, Facet, Sql } from "../types/activity.ts";
import { accessWhere, mustSee } from "./access.ts";

const FACET_LIMIT = 100;

export const INSERT_ACTIVITY = `INSERT INTO activity (${ACTIVITY_COLUMNS.join(", ")}) VALUES (${ACTIVITY_COLUMNS.map((_, i) => `?${i + 1}`).join(", ")})`;

const prepare = (db: D1Database, sql: string, params: (string | number)[]) => db.prepare(sql).bind(...params);

/** Stores one checked row (log.ts is the only writer). */
export async function insertActivity(access: Access, db: D1Database, row: ActivityRecord): Promise<void> {
	mustSee(access, typeof row.repo === "string" ? row.repo : null, typeof row.account === "string" ? row.account : null);
	await db.prepare(INSERT_ACTIVITY).bind(...ACTIVITY_COLUMNS.map((c) => row[c])).run();
}

// ---------- watchdog flags ----------

/**
 * Whether `f` (an `activity` row's alias or table name) has had progress since: a later row on the
 * same task (its repository and issue, else its conversation) with outcome `ok`, such as the run
 * starting or a reply. Two lookups rather than one OR, so a task's uses its (repo, issue, at) index.
 */
const progressSince = (f: string) => `(EXISTS (SELECT 1 FROM activity a WHERE a.repo = ${f}.repo AND a.issue = ${f}.issue AND a.at > ${f}.at AND a.outcome = 'ok')
	OR (${f}.issue IS NULL AND ${f}.external_session IS NOT NULL
		AND EXISTS (SELECT 1 FROM activity a WHERE a.external_session = ${f}.external_session AND a.at > ${f}.at AND a.outcome = 'ok')))`;

/** A listed row's watchdog flag: `open`, `cleared`, or NULL for a row of any other kind. */
const FLAG = `CASE WHEN activity.kind <> 'watchdog.flagged' THEN NULL WHEN ${progressSince("activity")} THEN 'cleared' ELSE 'open' END`;

/** The flag filter. Naming the kind first reads only the flags, through the (kind, at) index. */
function flagWhere(q: ActivityQuery): Sql[] {
	if (!q.flag?.length) return [];
	return [{ sql: "kind = 'watchdog.flagged'", params: [] }, inList(FLAG, q.flag)];
}

// ---------- GET /api/activity ----------

/** The meta block: counts, facets and chart data. `unfiltered` is what `totalRowCount` counts. */
async function meta(db: D1Database, q: ActivityQuery, unfiltered: Sql, pass2: Sql, pass3: Sql): Promise<ActivityMeta> {
	const count = (where: Sql) =>
		first(CountRow, prepare(db, `SELECT count(*) AS n FROM activity WHERE ${where.sql}`, where.params), "activity count").then((r) => r?.n ?? 0);
	const facet = async (column: string, where = pass3, value = column): Promise<[string, Facet]> => {
		const rows = await all(
			FacetRow,
			prepare(
				db,
				`SELECT ${value} AS value, count(*) AS total FROM activity WHERE ${where.sql} AND ${value} IS NOT NULL
				 GROUP BY 1 ORDER BY total DESC, value LIMIT ${FACET_LIMIT}`,
				where.params,
			),
			`activity facet ${column}`,
		);
		return [column, { rows: rows.map((r) => ({ value: r.value, total: r.total })), total: rows.reduce((n, r) => n + r.total, 0) }];
	};
	const slider = async (): Promise<[string, Facet]> => {
		const b = await first(
			BoundsRow,
			prepare(db, `SELECT min(${SLIDER_COLUMN}) AS min, max(${SLIDER_COLUMN}) AS max, count(${SLIDER_COLUMN}) AS total FROM activity WHERE ${pass2.sql}`, pass2.params),
			"activity duration bounds",
		);
		return [SLIDER_COLUMN, { rows: [], total: b?.total ?? 0, ...(b?.min != null && { min: b.min }), ...(b?.max != null && { max: b.max }) }];
	};
	const range = async (): Promise<{ from: number; to: number } | null> => {
		if (q.at) return q.at;
		const b = await first(BoundsRow, prepare(db, `SELECT min(at) AS min, max(at) AS max, count(*) AS total FROM activity WHERE ${pass3.sql}`, pass3.params), "activity range");
		return b?.min != null && b.max != null ? { from: b.min, to: b.max } : null;
	};

	const [totalRowCount, filterRowCount, facets, bounds, span] = await Promise.all([
		count(unfiltered),
		count(pass3),
		Promise.all([...CHECKBOX_COLUMNS.map((column) => facet(column)), facet(FLAG_COLUMN, and([{ sql: "kind = 'watchdog.flagged'", params: [] }, pass3]), FLAG)]),
		slider(),
		range(),
	]);
	const size = bucketMs(span ? span.to - span.from : 0);
	const chartRows = span
		? await all(
				ChartRow,
				prepare(db, `SELECT (at / CAST(? AS INTEGER)) * CAST(? AS INTEGER) AS bucket, level, count(*) AS n FROM activity WHERE ${pass3.sql} GROUP BY bucket, level`, [size, size, ...pass3.params]),
				"activity chart",
			)
		: [];
	return {
		totalRowCount,
		filterRowCount,
		facets: Object.fromEntries([...facets, bounds]),
		chartData: span ? chartPoints(chartRows, span.from, span.to, size) : [],
		intervalMs: size,
	};
}

/**
 * One page of the activity `access` sees, newest first, or oldest first with `sort=at.asc`. `next`
 * pages go on in that order from `cursor`, `prev` pages the other way (Live, newest first). A page
 * never splits rows that share one `at`, since the next page reads strictly past it: it ends before
 * such a group, or, when the group fills the page, returns it whole. `_meta=false` skips the meta block.
 */
export async function activityPage(access: Access, db: D1Database, q: ActivityQuery, now: number = Date.now()): Promise<ActivityList> {
	const seen = accessWhere(access);
	const { other: stored, slider } = filterWhere(q);
	const other = [...stored, ...flagWhere(q)];
	const pass2 = and([seen, ...other]);
	const pass3 = and([seen, ...other, ...slider]);
	const size = q.size ?? DEFAULT_SIZE;
	const prev = q.direction === "prev";
	const cursor = q.cursor;
	// Whether this page reads forward in time: oldest first, or newest first read backwards.
	const forward = (q.sort === "at.asc") !== prev;

	const where = cursor === undefined ? pass3 : and([pass3, { sql: forward ? "at > ?" : "at < ?", params: [cursor] }]);
	const order = forward ? "at ASC, id ASC" : "at DESC, id DESC";
	const rows = await all(ListedRow, prepare(db, `SELECT *, ${FLAG} AS flag FROM activity WHERE ${where.sql} ORDER BY ${order} LIMIT CAST(? AS INTEGER)`, [...where.params, size + 1]), "activity");

	let page = rows.slice(0, size);
	const more = rows.length > size;
	const boundary = rows[size]?.at;
	if (boundary !== undefined) {
		while (page.length && page[page.length - 1]?.at === boundary) page.pop();
		if (!page.length) {
			const tied = and([where, { sql: "at = ?", params: [boundary] }]);
			page = await all(ListedRow, prepare(db, `SELECT *, ${FLAG} AS flag FROM activity WHERE ${tied.sql} ORDER BY ${order}`, tied.params), "activity tied rows");
		}
	}
	if (prev) page.reverse();

	const start = page[0]?.at;
	const end = page[page.length - 1]?.at;
	const task = q.scope === "task" && q.repo && q.issue !== undefined ? filterWhere({ repo: q.repo, issue: q.issue }).other : [];
	return {
		data: page.map(activityView),
		meta: q._meta === "false" ? {} : await meta(db, q, and([seen, ...task]), pass2, pass3),
		// Rows remain past this page only when it stopped short of them.
		nextCursor: !prev && more && end !== undefined ? end : null,
		// An empty page keeps the cursor it was asked from, so a Live poll that found nothing asks again from there.
		prevCursor: start ?? cursor ?? now,
	};
}

// ---------- the runner's reads (runner-activity.ts) ----------

/** A task's recent rows in `repo`, newest first. */
export function taskActivity(access: Access, db: D1Database, repo: string, issue: number, limit: number): Promise<ActivityRow[]> {
	const where = and([accessWhere(access), { sql: "repo = ? AND issue = ?", params: [repo.toLowerCase(), issue] }]);
	return all(ActivityRow, prepare(db, `SELECT * FROM activity WHERE ${where.sql} ORDER BY at DESC, id DESC LIMIT ?`, [...where.params, limit]), "activity");
}

/** The Linear identifier and workspace on a task's latest Linear row (its webhook or dispatch), or null. */
export function taskRef(access: Access, db: D1Database, repo: string, issue: number): Promise<TaskRefRow | null> {
	const where = and([accessWhere(access), { sql: "repo = ? AND issue = ? AND integration = 'linear' AND external_ref IS NOT NULL", params: [repo.toLowerCase(), issue] }]);
	return first(TaskRefRow, prepare(db, `SELECT external_ref, account FROM activity WHERE ${where.sql} ORDER BY at DESC LIMIT 1`, where.params), "activity task ids");
}

/** Whether a `dispatch.sent` row's `data` is a stop's. Rows from before `factory-event` name it in their type. */
const isStop = (data: string) => `(coalesce(json_extract(${data}, '$.event'), '') = 'stop' OR coalesce(json_extract(${data}, '$.event_type'), '') = 'console-stop')`;

/** Whether the task was stopped, from the console or its origin, since `since`. */
export async function stoppedSince(access: Access, db: D1Database, repo: string, issue: number, since: number): Promise<boolean> {
	const where = and([
		accessWhere(access),
		{ sql: `kind = 'dispatch.sent' AND repo = ? AND issue = ? AND at >= ? AND ${isStop("data")}`, params: [repo.toLowerCase(), issue, since] },
	]);
	return (await first(AnyRow, prepare(db, `SELECT 1 FROM activity WHERE ${where.sql} LIMIT 1`, where.params), "activity stop")) !== null;
}

/** When run `runId` reported its start, or null. */
export async function runStartedAt(access: Access, db: D1Database, runId: string): Promise<number | null> {
	const where = and([accessWhere(access), { sql: "kind = 'run.started' AND run_id = ?", params: [runId] }]);
	return (await first(AtRow, prepare(db, `SELECT at FROM activity WHERE ${where.sql} ORDER BY at LIMIT 1`, where.params), "activity run start"))?.at ?? null;
}

// ---------- the watchdog (watchdog.ts) ----------

/** A flag of `cause` raised for `alias`'s task since that row: the rule doesn't flag it again. */
const flaggedSince = (alias: string, cause: string, same: string) => `NOT EXISTS (
	SELECT 1 FROM activity f WHERE f.kind = 'watchdog.flagged' AND f.at >= ${alias}.at AND ${same}
	AND json_extract(f.data, '$.cause') = '${cause}')`;

/**
 * The watchdog's rules: `?1` is the latest a row may be to count, `?2` how far back to look, and
 * for `run_not_started`, `?3` how long ago a run may have started and still be running.
 *
 * - Run never started: a dispatch (but a stop, which runs no stage) with no `run.started` on its
 *   task since. A task whose earlier run is still going is skipped: the new run waits behind it.
 * - Run never ended: a `run.started` with no `run.finished` for its run.
 * - Request left unanswered: an integration's request in a conversation (a Linear agent session)
 *   with no other row on that conversation since: no dispatch, no reply, no refusal, no error.
 */
export const WATCHDOG_RULES = {
	run_not_started: `SELECT d.* FROM activity d
	WHERE d.kind = 'dispatch.sent' AND d.at <= ?1 AND d.at > ?2 AND d.repo IS NOT NULL AND d.issue IS NOT NULL
	AND NOT ${isStop("d.data")}
	AND NOT EXISTS (SELECT 1 FROM activity r WHERE r.kind = 'run.started' AND r.repo = d.repo AND r.issue = d.issue AND r.at >= d.at)
	AND NOT EXISTS (SELECT 1 FROM activity r WHERE r.kind = 'run.started' AND r.repo = d.repo AND r.issue = d.issue AND r.at > ?3
		AND NOT EXISTS (SELECT 1 FROM activity e WHERE e.kind = 'run.finished' AND e.run_id = r.run_id))
	AND ${flaggedSince("d", "run_not_started", "f.repo = d.repo AND f.issue = d.issue")}`,
	run_not_ended: `SELECT r.* FROM activity r
	WHERE r.kind = 'run.started' AND r.at <= ?1 AND r.at > ?2 AND r.run_id IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM activity e WHERE e.kind = 'run.finished' AND e.run_id = r.run_id)
	AND ${flaggedSince("r", "run_not_ended", "f.run_id = r.run_id")}`,
	request_unanswered: `SELECT w.* FROM activity w
	WHERE w.kind = 'webhook.received' AND w.level <> 'debug' AND w.at <= ?1 AND w.at > ?2 AND w.external_session IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.at >= w.at AND a.external_session = w.external_session
		AND a.id <> w.id AND a.kind <> 'webhook.received')
	AND ${flaggedSince("w", "request_unanswered", "f.external_session = w.external_session")}`,
} as const;

/** The flags still open: no progress on their task since (`progressSince`), the same rule as the list's `flag=open`. */
export const OPEN_FLAGS = `SELECT f.* FROM activity f WHERE f.kind = 'watchdog.flagged' AND NOT ${progressSince("f")}`;

/**
 * `sql`'s rows that `access` sees, in `order`. The rule's placeholders are numbered (?1…?n), and
 * SQLite numbers the filter's plain `?` after the highest, so its values follow the rule's.
 */
function scoped(access: Access, db: D1Database, sql: string, params: number[], order: string, source: string): Promise<ActivityRow[]> {
	const seen = accessWhere(access);
	return all(ActivityRow, prepare(db, `SELECT * FROM (${sql}) WHERE ${seen.sql} ORDER BY ${order}`, [...params, ...seen.params]), source);
}

/** The rows a watchdog rule matches, oldest first. */
export const watchdogRows = (access: Access, db: D1Database, rule: keyof typeof WATCHDOG_RULES, params: number[]): Promise<ActivityRow[]> =>
	scoped(access, db, WATCHDOG_RULES[rule], params, "at", `watchdog ${rule}`);

/** The open flags (OPEN_FLAGS), newest first. */
export const openFlags = (access: Access, db: D1Database): Promise<ActivityRow[]> => scoped(access, db, OPEN_FLAGS, [], "at DESC", "watchdog open flags");

/** Deletes the rows `access` sees from before `before` (epoch ms); returns how many. */
export async function pruneActivity(access: Access, db: D1Database, before: number): Promise<number> {
	const where = and([accessWhere(access), { sql: "at < ?", params: [before] }]);
	const r = await prepare(db, `DELETE FROM activity WHERE ${where.sql}`, where.params).run();
	return Number(r.meta.changes ?? 0);
}
