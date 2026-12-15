import type { RunRow } from "../data/runs.ts";
import type { Status, Task } from "../data/tasks.ts";

export const RUN_WINDOW = 50;

/** How many tasks are in each status. */
export function statusCounts(tasks: Pick<Task, "status">[]): Record<Status, number> {
	const c: Record<Status, number> = { waiting: 0, running: 0, failed: 0, done: 0 };
	for (const t of tasks) c[t.status]++;
	return c;
}

export interface RunPoint {
	/** 1-based position in the series, oldest first. */
	n: number;
	id: number;
	status: RunRow["status"];
	durationSec: number;
	startedAt: string;
	issue: number | null;
	stage: string | null;
}

/** The most recent `limit` runs in run order (oldest first), one point per run. */
export function outcomeSeries(runs: RunRow[], limit = RUN_WINDOW): RunPoint[] {
	return [...runs]
		.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt) || a.id - b.id)
		.slice(-limit)
		.map((r, i) => ({
			n: i + 1,
			id: r.id,
			status: r.status,
			durationSec: r.durationSec,
			startedAt: r.startedAt,
			issue: r.issue,
			stage: r.stage,
		}));
}
