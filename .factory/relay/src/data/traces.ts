// Run traces (specs/run-traces.md, Relay: storage): `traces`, one row per stage run, and `spans`,
// its turns, tool calls and subagents. `spans` has no `repo` column, so a span is always read,
// written and deleted through its trace. Repositories are stored lowercase. The transcript is in R2
// (traces.ts); a row's `transcript_bytes` says whether it is there.
import { Span, type TraceSpans } from "../../../runner/schemas/trace.ts";
import { all, first } from "../db.ts";
import { ExpiredTraceRow, RepoRow, RowTraceRow, SpanRow, TraceIdRow, TraceRow, TraceSummaryRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import type { StageRow } from "../types/traces.ts";
import { AccessError, canSee, mustSee, repoWhere } from "./access.ts";
import { jsonChunks } from "./json-rows.ts";

const SPAN_COLUMNS = [
	"seq", "parent", "type", "name", "ref", "started_at", "duration_ms", "model", "input_tokens", "cache_read_tokens", "cache_write_tokens", "output_tokens", "cost_usd", "error",
	"input_preview", "output_preview", "lines",
] as const;
const SUMMARY = "id, issue, run_id, stage, model, status, started_at, duration_ms, cost_usd";

/**
 * Stores a trace and its spans for `repo`, all or nothing. False when `repo` already has this trace,
 * which is left as it was. A trace with this ID in a repository `access` can't see is not found.
 */
export async function saveTrace(access: Access, db: D1Database, repo: string, runId: string, { trace: t, spans }: TraceSpans, now: number): Promise<boolean> {
	mustSee(access, repo);
	const row = db
		.prepare(
			`INSERT INTO traces (id, repo, issue, run_id, stage, model, status, started_at, duration_ms, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_usd, other_cost_usd, spans_dropped, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			t.id, repo.toLowerCase(), t.issue, runId, t.stage, t.model, t.status, t.started_at, t.duration_ms,
			t.input_tokens, t.cache_read_tokens, t.cache_write_tokens, t.output_tokens, t.cost_usd, t.other_cost_usd, t.spans_dropped, now,
		);
	const insert = `INSERT INTO spans (trace_id, ${SPAN_COLUMNS.join(", ")}) SELECT ?, ${SPAN_COLUMNS.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?)`;
	try {
		// One transaction: a repeated ID fails the first statement, so nothing of it is written.
		await db.batch([row, ...jsonChunks(spans).map((json) => db.prepare(insert).bind(t.id, json))]);
		return true;
	} catch (e) {
		const owner = await first(RepoRow, db.prepare("SELECT repo FROM traces WHERE id = ?").bind(t.id), "trace owner");
		if (!owner) throw e;
		if (!canSee(access, owner.repo)) throw new AccessError();
		return false;
	}
}

/** A trace of `repo`, or null when there is none or `access` can't see it. */
export function findTrace(access: Access, db: D1Database, repo: string, id: string): Promise<TraceRow | null> {
	const scope = repoWhere(access);
	return first(TraceRow, db.prepare(`SELECT * FROM traces WHERE id = ? AND repo = ? AND (${scope.sql})`).bind(id, repo.toLowerCase(), ...scope.params), "traces");
}

/** A trace's spans, in order. */
export async function spansOf(access: Access, db: D1Database, repo: string, id: string): Promise<Span[]> {
	const scope = repoWhere(access, "t.repo");
	const rows = await all(
		SpanRow,
		db.prepare(`SELECT s.* FROM spans s JOIN traces t ON t.id = s.trace_id WHERE t.id = ? AND t.repo = ? AND (${scope.sql}) ORDER BY s.seq`).bind(id, repo.toLowerCase(), ...scope.params),
		"spans",
	);
	return rows.map(({ trace_id: _, ...s }) => s);
}

/** The other traces of a trace's Actions run, oldest first. */
export function runTraces(access: Access, db: D1Database, t: Pick<TraceRow, "id" | "repo" | "run_id">): Promise<TraceSummaryRow[]> {
	const scope = repoWhere(access);
	return all(TraceSummaryRow, db.prepare(`SELECT ${SUMMARY} FROM traces WHERE repo = ? AND run_id = ? AND id <> ? AND (${scope.sql}) ORDER BY started_at, id`).bind(t.repo, t.run_id, t.id, ...scope.params), "run traces");
}

/** A task's traces, oldest first. */
export function taskTraces(access: Access, db: D1Database, repo: string, issue: number): Promise<TraceSummaryRow[]> {
	const scope = repoWhere(access);
	return all(TraceSummaryRow, db.prepare(`SELECT ${SUMMARY} FROM traces WHERE repo = ? AND issue = ? AND (${scope.sql}) ORDER BY started_at, id`).bind(repo.toLowerCase(), issue, ...scope.params), "task traces");
}

/** Those of `ids` that are still stored for `repo`. */
export async function storedTraces(access: Access, db: D1Database, repo: string, ids: readonly string[]): Promise<Set<string>> {
	if (!ids.length) return new Set();
	const scope = repoWhere(access);
	const rows = await all(
		TraceIdRow,
		db.prepare(`SELECT id FROM traces WHERE id IN (SELECT value FROM json_each(?)) AND repo = ? AND (${scope.sql})`).bind(JSON.stringify(ids), repo.toLowerCase(), ...scope.params),
		"stored traces",
	);
	return new Set(rows.map((r) => r.id));
}

/**
 * The trace of each finished stage in the activity log, by the row's ID: the latest one of the same
 * repository, run and stage that started before the row. A run can repeat a stage.
 */
export async function tracesOfRows(access: Access, db: D1Database, rows: readonly StageRow[]): Promise<Map<string, string>> {
	if (!rows.length) return new Map();
	const scope = repoWhere(access, "t.repo");
	const field = (name: keyof StageRow) => `json_extract(r.value, '$.${name}')`;
	const found = await all(
		RowTraceRow,
		db
			.prepare(
				`SELECT ${field("id")} AS id, (
					SELECT t.id FROM traces t WHERE t.repo = ${field("repo")} AND t.run_id = ${field("run_id")} AND t.stage = ${field("stage")} AND t.started_at <= ${field("at")} AND (${scope.sql})
					ORDER BY t.started_at DESC LIMIT 1
				) AS trace_id FROM json_each(?) r`,
			)
			.bind(...scope.params, JSON.stringify(rows)),
		"activity traces",
	);
	return new Map(found.flatMap((r) => (r.trace_id === null ? [] : [[r.id, r.trace_id] as const])));
}

/** Records that R2 holds a trace's transcript. False when the trace is gone or already had one. */
export async function setTranscript(access: Access, db: D1Database, repo: string, id: string, bytes: number): Promise<boolean> {
	const scope = repoWhere(access);
	const r = await db.prepare(`UPDATE traces SET transcript_bytes = ? WHERE id = ? AND repo = ? AND transcript_bytes IS NULL AND (${scope.sql})`).bind(bytes, id, repo.toLowerCase(), ...scope.params).run();
	return Number(r.meta.changes ?? 0) > 0;
}

/**
 * Up to `limit` traces stored before `before` (epoch ms), oldest first. Without `transcripts`, only
 * those with none in R2.
 */
export function expiredTraces(access: Access, db: D1Database, before: number, limit: number, transcripts: boolean): Promise<ExpiredTraceRow[]> {
	const scope = repoWhere(access);
	return all(
		ExpiredTraceRow,
		db.prepare(`SELECT id, repo FROM traces WHERE created_at < ? ${transcripts ? "" : "AND transcript_bytes IS NULL"} AND (${scope.sql}) ORDER BY created_at LIMIT ?`).bind(before, ...scope.params, limit),
		"expired traces",
	);
}

/** Deletes traces and their spans, all or nothing. */
export async function deleteTraces(access: Access, db: D1Database, ids: readonly string[]): Promise<void> {
	const scope = repoWhere(access);
	const list = JSON.stringify(ids);
	const seen = `SELECT id FROM traces WHERE id IN (SELECT value FROM json_each(?)) AND (${scope.sql})`;
	await db.batch([
		db.prepare(`DELETE FROM spans WHERE trace_id IN (${seen})`).bind(list, ...scope.params),
		db.prepare(`DELETE FROM traces WHERE id IN (${seen})`).bind(list, ...scope.params),
	]);
}
