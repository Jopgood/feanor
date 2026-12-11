// Request bodies of the runner's routes (`POST /runner/*`), parsed after the OIDC check.
import * as z from "zod";
import { BudgetUsd } from "../../../runner/schemas/blueprint.ts";

export const ACTIVITY_TYPES = ["thought", "elicitation", "response", "error"] as const;

/** Every `/runner/message|activity|state` body names its tracking issue. */
export const RunnerBody = z.looseObject({ issue: z.union([z.number(), z.string()]).nullish() });

/** `/runner/message`: a comment on the task's Linear issue, in a thread when `thread` is set. */
export const RunnerMessage = z.looseObject({
	text: z.string().min(1),
	thread: z.union([z.string(), z.number()]).nullish(),
});

/** `/runner/activity`: an agent activity, with choices when it is an elicitation. */
export const RunnerActivity = z.looseObject({
	type: z.enum(ACTIVITY_TYPES),
	body: z.string(),
	options: z.array(z.looseObject({ label: z.string(), value: z.string() })).nullish(),
});

/** `/runner/state`: the stage that started. */
export const RunnerState = z.looseObject({ stage: z.union([z.string(), z.number()]).nullish() });

export const MAX_STEPS = 20;

/** `/runner/sub-issues`: the delivery steps of a spec. */
export const SubIssuesBody = z.looseObject({
	issue: z.string().min(1),
	spec: z.string().optional(),
	steps: z
		.array(
			z.looseObject({
				title: z.string().refine((s) => s.trim() !== "", "expected a title"),
				description: z.string().optional(),
			}),
		)
		.min(1)
		.max(MAX_STEPS),
});
export type SubIssuesBody = z.infer<typeof SubIssuesBody>;
export type Step = SubIssuesBody["steps"][number];

/** The most a task's budget can be raised to, in US dollars. */
export const MAX_BUDGET_USD = 100_000;

/** `/runner/budget`: the requester raised the task's budget. */
export const RunnerBudget = z.looseObject({
	issue: z.number().int().positive(),
	budget_usd: BudgetUsd.max(MAX_BUDGET_USD),
});
export type RunnerBudget = z.infer<typeof RunnerBudget>;
