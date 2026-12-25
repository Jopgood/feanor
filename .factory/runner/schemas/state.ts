// The task state stored in the hidden comment on the tracking issue (state.ts).
// Only the fields the runner and the console API read; unknown keys are kept.
import * as z from "zod";
import { IntegrationName, OriginCan } from "./factory-event.ts";

/** One stage's outputs, as the worker returned them, plus `sub_issues`, `steps_url` and `mirror_error` added by the runner (`StepIssues`). */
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

/**
 * Where a task was asked from, and so where its questions and results go. A task from a GitHub issue
 * has no `can`: its tracking issue is its origin, and the runner comments there itself.
 */
export const TaskOrigin = z.looseObject({
	integration: IntegrationName,
	/** Its name for people, as the relay sent it. */
	displayName: z.string().optional(),
	can: OriginCan.optional(),
	/** The item's own ID in the integration, such as a Linear issue's UUID. */
	ref: z.string().nullish(),
	/** The integration's conversation, such as a Linear agent session. */
	session: z.string().nullish(),
	/** The thread replies go in, when it isn't the session. */
	thread: z.string().nullish(),
	/** The item's description when the task started, to tell a run it changed. */
	description: z.string().nullish(),
	/** The files the requester's messages link to, that only the integration can fetch. */
	attachments: z.array(z.string()).optional(),
});
export type TaskOrigin = z.infer<typeof TaskOrigin>;

export const TaskState = z.looseObject({
	issue: z.number().optional(),
	/** Missing on a GitHub task from before origins were stored. */
	origin: TaskOrigin.optional(),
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
});
export type TaskState = z.infer<typeof TaskState>;

/** A state as stored: one from before `origin` has these fields instead, which `readState` maps (legacy.ts). */
export const StoredTaskState = TaskState.extend({
	linear: z.string().nullish(),
	linearDescription: z.string().nullish(),
	linearThread: z.string().nullish(),
	agentSession: z.string().nullish(),
});
export type StoredTaskState = z.infer<typeof StoredTaskState>;
