// `GET /api/repos/:owner/:repo/tasks/:issue`: the task with its traced steps (the relay's D1 `steps`).
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { get, POLLED, repoApi } from "./client.ts";
import { keys } from "./keys.ts";
import { Task } from "./tasks.ts";
import { TraceSummary } from "./traces.ts";

/** One finished run of a stage, as the runner traced it. */
export const TaskStep = z.looseObject({
	stage: z.string(),
	run_url: z.string(),
	model: z.string(),
	effort: z.string().nullable(),
	cost_usd: z.number(),
	duration_ms: z.number(),
	/** The route taken, `wait`, `failed` or `gate:<name>`. */
	result: z.string(),
	questions: z.number(),
	/** ISO 8601. */
	started_at: z.string(),
	/** Its run trace: `expired` past the relay's retention, `missing` when it never had one or its upload failed. */
	trace: z.looseObject({ id: z.string().nullable(), status: z.enum(["stored", "expired", "missing"]) }),
});
export type TaskStep = z.infer<typeof TaskStep>;

/** The task with its steps, oldest first, and the traces of its stages that were cut off, which have no step. */
export const TaskDetail = z.looseObject({ ...Task.shape, steps: z.array(TaskStep), interruptedTraces: z.array(TraceSummary) });
export type TaskDetail = z.infer<typeof TaskDetail>;

export const taskQuery = (repo: string, issue: number) =>
	queryOptions({ queryKey: keys.repo(repo).task(issue), queryFn: ({ signal }) => get(repoApi(repo, "tasks", issue), TaskDetail, signal), ...POLLED });
