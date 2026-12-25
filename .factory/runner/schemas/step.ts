// One finished run of a stage: the runner posts it to the relay (`POST /runner/trace`),
// the relay stores it in D1's `steps` and serves it back (`GET /runner/steps`, the `/api` task detail).
import * as z from "zod";
import { Effort } from "./blueprint.ts";

const text = (max: number) => z.string().min(1).max(max);

export const StepRecord = z.looseObject({
	/** The GitHub tracking issue. */
	issue: z.number().int().positive(),
	/** The Linear issue id, when the task came from one. The key stays: relays require it. */
	linear: z.string().max(200).nullable(),
	stage: text(100),
	run_url: text(500),
	preset: text(100),
	worker: text(100),
	model: text(100),
	effort: Effort.nullable(),
	budget_usd: z.number().nonnegative().nullable(),
	cost_usd: z.number().nonnegative(),
	/** ISO 8601. */
	started_at: z.iso.datetime(),
	duration_ms: z.number().int().nonnegative(),
	/** The route taken, `wait`, `failed` or `gate:<name>`. */
	result: text(100),
	/** 1 when the stage waited with a question for the requester. */
	questions: z.union([z.literal(0), z.literal(1)]),
	/** The run's trace (schemas/trace.ts). None when `claude` didn't run, and on older steps. */
	trace_id: z.uuid().nullish(),
});
export type StepRecord = z.infer<typeof StepRecord>;
