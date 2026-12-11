// Responses from Feanor's control plane (the relay Worker) at `/runner/*`.
import * as z from "zod";
import { BudgetUsd } from "./blueprint.ts";
import { StepRecord } from "./step.ts";

/** `POST /runner/token`: a GitHub App installation token. */
export const AppTokenResponse = z.looseObject({ token: z.string().min(1) });

/** `POST /runner/sub-issues`: the Linear sub-issues the relay created, in step order. */
export const SubIssue = z.looseObject({
	step: z.number(),
	title: z.string(),
	identifier: z.string(),
	url: z.string().optional(),
});
export type SubIssue = z.infer<typeof SubIssue>;
export const SubIssuesResponse = z.array(SubIssue);

/** `GET /runner/issue`: a Linear issue as it is now, with its latest comments, oldest first. */
export const LinearIssue = z.looseObject({
	id: z.string(),
	identifier: z.string(),
	title: z.string(),
	description: z.string(),
	url: z.string(),
	status: z.string().nullable(),
	comments: z.array(z.looseObject({ author: z.string(), createdAt: z.string(), body: z.string() })),
});
export type LinearIssue = z.infer<typeof LinearIssue>;

/** `GET /runner/steps`: the task's step records, and the requester's budget raise for the issue, if any. */
export const StepsResponse = z.looseObject({ steps: z.array(StepRecord), budget_usd: BudgetUsd.nullish() });
export type StepsResponse = z.infer<typeof StepsResponse>;
