// Responses from Feanor's control plane (the relay Worker) at `/runner/*`.
import * as z from "zod";
import { BudgetUsd } from "./blueprint.ts";
import { StepRecord } from "./step.ts";

/** `POST /runner/token`: a GitHub App installation token. */
export const AppTokenResponse = z.looseObject({ token: z.string().min(1) });

/** A delivery step's issue: its mirror in the origin when it has one, else its tracking issue. */
export const SubIssue = z.looseObject({
	step: z.number(),
	title: z.string(),
	identifier: z.string(),
	url: z.string().optional(),
	/** Its tracking issue on GitHub. A relay from before `POST /runner/steps` sends none. */
	issue: z.number().optional(),
});
export type SubIssue = z.infer<typeof SubIssue>;
/** `POST /runner/sub-issues`: the mirrors, in step order, from a relay older than `POST /runner/steps`. */
export const SubIssuesResponse = z.array(SubIssue);
/** `POST /runner/steps`: the task's steps in order, its page in the console, and why some steps have no mirror. */
export const StepsCreatedResponse = z.looseObject({ steps: z.array(SubIssue), console: z.string(), mirror_error: z.string().optional() });

/** `GET /runner/issue`: the item a task was asked on, as it is now in its origin, with its latest comments, oldest first. */
export const OriginItem = z.looseObject({
	id: z.string(),
	identifier: z.string(),
	title: z.string(),
	description: z.string(),
	url: z.string(),
	status: z.string().nullable(),
	comments: z.array(z.looseObject({ author: z.string(), createdAt: z.string(), body: z.string() })),
	/** The files its text links to, that only the origin can fetch. A relay older than this field sends none. */
	attachments: z.array(z.string()).optional(),
});
export type OriginItem = z.infer<typeof OriginItem>;

/** `GET /runner/steps`: the task's step records, and the requester's budget raise for the issue, if any. */
export const StepsResponse = z.looseObject({ steps: z.array(StepRecord), budget_usd: BudgetUsd.nullish() });
export type StepsResponse = z.infer<typeof StepsResponse>;

/** One row of the relay's activity log, as `GET /runner/activity` sends it: the fields a retry's context uses. */
export const TaskActivityRow = z.looseObject({
	at: z.string(),
	level: z.string(),
	kind: z.string(),
	outcome: z.string(),
	stage: z.string().nullish(),
	run_id: z.string().nullish(),
	message: z.string(),
	data: z.unknown(),
});
export type TaskActivityRow = z.infer<typeof TaskActivityRow>;

/** `GET /runner/activity?issue=`: the task's recent rows, newest first. */
export const TaskActivityResponse = z.looseObject({ data: z.array(TaskActivityRow) });

/**
 * `POST /runner/spans`: whether the relay wants the transcript now, already has it, or has no R2
 * bucket to keep it in. A trace that was stored before answers the same, with 409.
 */
export const SpansResponse = z.looseObject({ transcript: z.enum(["wanted", "stored", "no-bucket"]) });
export type SpansResponse = z.infer<typeof SpansResponse>;
