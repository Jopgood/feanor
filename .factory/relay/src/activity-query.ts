// `GET /api/activity`'s query, read as filters (specs/observability.md): the data-table-filters list
// contract's checkbox, slider and range filters as SQL fragments with bound parameters only, the
// chart's buckets, and a stored row as the list sends it. The statements, and who may see which
// rows, are in data/activity.ts and data/access.ts.
import type * as z from "zod";
import type { ActivityQuery, ActivityRow, ChartRow } from "./schemas/activity.ts";
import { LEVELS } from "./types/activity.ts";
import type { ActivityView, ChartPoint, Sql } from "./types/activity.ts";

export const DEFAULT_SIZE = 50;
const MAX_BUCKETS = 2000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The checkbox filters and their columns. Each gets a facet. */
export const CHECKBOX_COLUMNS = ["level", "source", "kind", "outcome", "integration", "repo", "stage"] as const;
/** The slider's column; its facet is its bounds. */
export const SLIDER_COLUMN = "duration_ms";
/** The watchdog flag's state: a checkbox filter with a facet, computed in data/activity.ts rather than stored. */
export const FLAG_COLUMN = "flag";

export const inList = (column: string, values: string[]): Sql => ({ sql: `${column} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(values)] });
/** `parts` joined with AND, each in parentheses; none is every row. */
export const and = (parts: Sql[]): Sql => ({
	sql: parts.length ? parts.map((p) => `(${p.sql})`).join(" AND ") : "1 = 1",
	params: parts.flatMap((p) => p.params),
});

/** The stored columns' filters as SQL, split by pass: everything but the slider, and the slider. */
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
export function activityView<R extends ActivityRow>(row: R): R & ActivityView {
	let data: unknown = null;
	try {
		data = row.data ? JSON.parse(row.data) : null;
	} catch {
		data = null; // the log writes JSON; a row that isn't is shown without its data
	}
	return { ...row, at: new Date(row.at).toISOString(), data };
}
