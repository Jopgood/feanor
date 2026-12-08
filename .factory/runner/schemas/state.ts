// The task state stored in the hidden comment on the tracking issue (state.ts).
// Only the fields the runner and the console API read; unknown keys are kept.
import * as z from "zod";

/** One stage's outputs, as the worker returned them, plus `sub_issues` added by the runner. */
export const StageOutputs = z.record(z.string(), z.unknown());
export type StageOutputs = z.infer<typeof StageOutputs>;

export const ThreadEntry = z.looseObject({
	from: z.string(),
	text: z.string(),
	unposted: z.boolean().optional(),
});
export type ThreadEntry = z.infer<typeof ThreadEntry>;

/** `{url, stage}`; older entries are plain URL strings. */
export const RunEntry = z.union([z.string(), z.looseObject({ url: z.string(), stage: z.string().nullable() })]);
export type RunEntry = z.infer<typeof RunEntry>;

export const TaskState = z.looseObject({
	issue: z.number().optional(),
	linear: z.string().nullish(),
	/** The Linear issue's description when the task started, to tell a run it changed. */
	linearDescription: z.string().nullish(),
	request: z.string().optional(),
	earlier: z
		.looseObject({ request: z.string().optional(), outputs: z.record(z.string(), StageOutputs).optional() })
		.optional(),
	next: z.string().optional(),
	waiting: z.string().nullish(),
	outputs: z.record(z.string(), StageOutputs).optional(),
	thread: z.array(ThreadEntry).optional(),
	cost_usd: z.number().optional(),
	runs: z.array(RunEntry).optional(),
	done: z.boolean().optional(),
	stopped: z.boolean().optional(),
	failed: z.looseObject({ stage: z.string(), error: z.string() }).nullish(),
	linearThread: z.string().nullish(),
	agentSession: z.string().nullish(),
});
export type TaskState = z.infer<typeof TaskState>;
