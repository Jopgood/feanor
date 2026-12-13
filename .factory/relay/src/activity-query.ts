// The SQL behind `GET /api/activity` (specs/observability.md): the data-table-filters list contract
// over the `activity` table, with bound parameters only. Every query starts from the repositories
// the session can see (behavior 7), before any filter, so no filter can reach another repository.
//
// Three passes, as the contract describes: pass 2 is every filter but the duration slider and
// gives the slider its bounds, so they don't move while it is dragged; pass 3 adds the slider and
// gives the rows, the counts, the checkbox facets and the chart.
//
// Lists are bound as one JSON array and read with `json_each`, so a long list stays one parameter
// (D1 allows 100 per query). The fixtures server runs this same SQL on node:sqlite.
import type * as z from "zod";
import { all, first } from "./db.ts";
import { ActivityRow, BoundsRow, ChartRow, FacetRow } from "./schemas/activity.ts";
import type { ActivityQuery } from "./schemas/activity.ts";
import { CountRow } from "./schemas/d1.ts";
import { LEVELS } from "./types/activity.ts";
import type { ActivityList, ActivityMeta, ActivityView, ChartPoint, Facet, Sql } from "./types/activity.ts";

export const DEFAULT_SIZE = 50;
const FACET_LIMIT = 100;
const MAX_BUCKETS = 2000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The checkbox filters and their columns. Each gets a facet. */
export const CHECKBOX_COLUMNS = ["level", "source", "kind", "outcome", "integration", "repo", "stage"] as const;
/** The slider's column; its facet is its bounds. */
export const SLIDER_COLUMN = "duration_ms";

const inList = (column: string, values: string[]): Sql => ({ sql: `${column} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(values)] });
const and = (parts: Sql[]): Sql => ({
	sql: parts.length ? parts.map((p) => `(${p.sql})`).join(" AND ") : "1 = 1",
	params: parts.flatMap((p) => p.params),
});

/**
 * Who sees what (behavior 7): rows of the repositories in `repos` (lowercased), and rows with no
 * repository yet from an integration account linked to one of them, such as a webhook from a
 * Linear workspace whose team isn't linked yet. `links` holds those accounts today.
 */
export function accessWhere(repos: string[]): Sql {
	const list = JSON.stringify(repos.map((r) => r.toLowerCase()));
	return {
		sql: `repo IN (SELECT value FROM json_each(?)) OR (repo IS NULL AND account IN (SELECT linear_org_id FROM links WHERE lower(repo) IN (SELECT value FROM json_each(?))))`,
		params: [list, list],
	};
}

/** The filters as SQL, split by pass: everything but the slider, and the slider. */
export function filterWhere(q: ActivityQuery): { other: Sql[]; slider: Sql[] } {
	const other: Sql[] = [];
	for (const column of CHECKBOX_COLUMNS) {
		const values = q[column];
		if (values?.length) other.push(inList(column, values));
	}
	if (q.issue !== undefined) other.push({ sql: "issue = ?", params: [q.issue] });
	if (q.external_ref) other.push({ sql: "external_ref = ?", params: [q.external_ref] });
	const run = q.run ?? q.run_id;
	if (run) other.push({ sql: "run_id = ?", params: [run] });
	if (q.at) other.push({ sql: "at BETWEEN ? AND ?", params: [q.at.from, q.at.to] });
	const duration = q.duration ?? q.duration_ms;
	const slider = duration ? [{ sql: `${SLIDER_COLUMN} BETWEEN ? AND ?`, params: [duration.from, duration.to] }] : [];
	return { other, slider };
}

/** The chart's bucket for a range: a minute up to an hour, 15 minutes up to a day, then an hour. */
export function bucketMs(rangeMs: number): number {
	if (rangeMs <= HOUR) return MINUTE;
	if (rangeMs <= 24 * HOUR) return 15 * MINUTE;
	return HOUR;
}

/** Every bucket from `from` to `to`, by level, zero where no row fell; only buckets with rows past MAX_BUCKETS. */
export function chartPoints(rows: z.infer<typeof ChartRow>[], from: number, to: number, size: number): ChartPoint[] {
	const points = new Map<number, ChartPoint>();
	const point = (timestamp: number): ChartPoint => {
		let p = points.get(timestamp);
		if (!p) {
			p = { timestamp, debug: 0, info: 0, warn: 0, error: 0 };
			points.set(timestamp, p);
		}
		return p;
	};
	const start = Math.floor(from / size) * size;
	if ((to - start) / size < MAX_BUCKETS) for (let t = start; t <= to; t += size) point(t);
	for (const r of rows) {
		const level = LEVELS.find((l) => l === r.level);
		if (level) point(r.bucket)[level] += r.n;
	}
	return [...points.values()].sort((a, b) => a.timestamp - b.timestamp);
}

/** A stored row as the list sends it. */
export function activityView(row: ActivityRow): ActivityView {
	let data: unknown = null;
	try {
		data = row.data ? JSON.parse(row.data) : null;
	} catch {
		data = null; // the log writes JSON; a row that isn't is shown without its data
	}
	return { ...row, at: new Date(row.at).toISOString(), data };
}

const prepare = (db: D1Database, sql: string, params: (string | number)[]) => db.prepare(sql).bind(...params);

/** The meta block: counts, facets and chart data. */
async function meta(db: D1Database, q: ActivityQuery, access: Sql, pass2: Sql, pass3: Sql): Promise<ActivityMeta> {
	const count = (where: Sql) =>
		first(CountRow, prepare(db, `SELECT count(*) AS n FROM activity WHERE ${where.sql}`, where.params), "activity count").then((r) => r?.n ?? 0);
	const facet = async (column: string): Promise<[string, Facet]> => {
		const rows = await all(
			FacetRow,
			prepare(
				db,
				`SELECT ${column} AS value, count(*) AS total FROM activity WHERE ${pass3.sql} AND ${column} IS NOT NULL
				 GROUP BY ${column} ORDER BY total DESC, value LIMIT ${FACET_LIMIT}`,
				pass3.params,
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
		count(access),
		count(pass3),
		Promise.all(CHECKBOX_COLUMNS.map(facet)),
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
 * One page of activity for a session that can see `repos`, newest first. `next` pages go back in
 * time from `cursor`, `prev` pages forward from it (Live). A page never splits rows that share
 * one `at`, since the next page reads strictly before it: it ends before such a group, or, when
 * the group fills the page, returns it whole. `_meta=false` skips the meta block.
 */
export async function activityPage(db: D1Database, q: ActivityQuery, repos: string[], now: number = Date.now()): Promise<ActivityList> {
	const access = accessWhere(repos);
	const { other, slider } = filterWhere(q);
	const pass2 = and([access, ...other]);
	const pass3 = and([access, ...other, ...slider]);
	const size = q.size ?? DEFAULT_SIZE;
	const prev = q.direction === "prev";
	const cursor = q.cursor;

	const where = cursor === undefined ? pass3 : and([pass3, { sql: prev ? "at > ?" : "at < ?", params: [cursor] }]);
	const order = prev ? "at ASC, id ASC" : "at DESC, id DESC";
	const rows = await all(ActivityRow, prepare(db, `SELECT * FROM activity WHERE ${where.sql} ORDER BY ${order} LIMIT CAST(? AS INTEGER)`, [...where.params, size + 1]), "activity");

	let page = rows.slice(0, size);
	const more = rows.length > size;
	const boundary = rows[size]?.at;
	if (boundary !== undefined) {
		while (page.length && page[page.length - 1]?.at === boundary) page.pop();
		if (!page.length) {
			const tied = and([where, { sql: "at = ?", params: [boundary] }]);
			page = await all(ActivityRow, prepare(db, `SELECT * FROM activity WHERE ${tied.sql} ORDER BY ${order}`, tied.params), "activity tied rows");
		}
	}
	if (prev) page.reverse();

	const newest = page[0]?.at;
	const oldest = page[page.length - 1]?.at;
	return {
		data: page.map(activityView),
		meta: q._meta === "false" ? {} : await meta(db, q, access, pass2, pass3),
		// Older rows remain only when this page stopped short of them.
		nextCursor: !prev && more && oldest !== undefined ? oldest : null,
		// An empty page keeps the cursor it was asked from, so a Live poll that found nothing asks again from there.
		prevCursor: newest ?? cursor ?? now,
	};
}
