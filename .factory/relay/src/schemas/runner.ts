// Request bodies of the runner's routes (`POST /runner/*`), parsed after the OIDC check.
import * as z from "zod";
import { BudgetUsd } from "../../../runner/schemas/blueprint.ts";
import { IntegrationName } from "../../../runner/schemas/factory-event.ts";
import { OUTPUT_EVENTS } from "../types/integration.ts";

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

/**
 * The integration a `/runner/attachment`, `issue` or `sub-issues` call is about. A runner from before
 * tasks had an origin names none, and only its Linear tasks call them.
 */
export const OriginIntegration = IntegrationName.default("linear");

/** `/runner/sub-issues`: the delivery steps of a spec, for the item `issue` in `integration`. */
export const SubIssuesBody = z.looseObject({
	integration: OriginIntegration,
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

/** `POST /runner/steps`: the delivery steps of the approved spec of the task `issue`, whatever its origin. */
export const StepsBody = SubIssuesBody.omit({ integration: true }).extend({ issue: z.number().int().positive() });
export type StepsBody = z.infer<typeof StepsBody>;

/** `/runner/event`: something a repository's output connections may want to hear. The watchdog's flags are the relay's own. */
export const RunnerEvent = z.looseObject({
	issue: z.number().int().positive(),
	kind: z.enum(OUTPUT_EVENTS).exclude(["watchdog"]),
	/** The pull request, for `pull_request_ready`. */
	pr: z.string().optional(),
});

/** The most a task's budget can be raised to, in US dollars. */
export const MAX_BUDGET_USD = 100_000;

/** `/runner/budget`: the requester raised the task's budget. */
export const RunnerBudget = z.looseObject({
	issue: z.number().int().positive(),
	budget_usd: BudgetUsd.max(MAX_BUDGET_USD),
});
export type RunnerBudget = z.infer<typeof RunnerBudget>;

/** The kinds the runner logs through `POST /runner/activity` (src/runner-activity.ts). */
export const RUNNER_KINDS = ["run.started", "run.finished", "stage.started", "stage.finished", "gate.blocked", "budget.blocked"] as const;

/**
 * `/runner/activity` with a `kind`: one activity row about the runner's own work. A Linear activity
 * on the same route has a `type` instead. The relay writes the message, the level and the task's
 * integration IDs itself; the repository and the run come from the OIDC token.
 */
export const RunnerLog = z.looseObject({
	kind: z.enum(RUNNER_KINDS),
	issue: z.number().int().positive(),
	stage: z.string().regex(/^[\w.-]{1,60}$/, "must be a stage name").optional(),
	/** Whether the stage failed, for `stage.finished`. */
	failed: z.boolean().optional(),
	duration_ms: z.number().int().nonnegative().optional(),
	cost_usd: z.number().nonnegative().optional(),
	/** Checked against the kind's own `data` schema by `log` (src/types/activity.ts). */
	data: z.record(z.string(), z.unknown()).optional(),
});
export type RunnerLog = z.infer<typeof RunnerLog>;

/** `GET /runner/activity?issue=`: the task's recent rows, newest first. */
export const RunnerActivityQuery = z.looseObject({
	issue: z.string().regex(/^\d{1,9}$/, "must be a whole number").transform(Number),
	limit: z.string().regex(/^\d{1,3}$/, "must be a whole number").transform(Number).optional(),
});
