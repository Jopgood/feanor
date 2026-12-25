// The factory definition: `factory.yaml` and the frontmatter of worker and automation files.
import * as z from "zod";
import { MAX_VOTES } from "./review.ts";

/** `claude --effort` levels. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const Effort = z.enum(EFFORTS);
export type Effort = z.infer<typeof Effort>;

/** Gates a route can carry. `approval`: the runner takes it only after the requester's explicit approval. */
export const Gate = z.literal("approval");
export type Gate = z.infer<typeof Gate>;

export const Route = z.looseObject({ stage: z.string(), when: z.string().optional(), gate: Gate.optional() });
export type Route = z.infer<typeof Route>;

/** An amount in US dollars: a task's budget, or a stage's limit for one run. */
export const BudgetUsd = z.number().positive().finite();

/** A lens of a review: the name of its file in `lenses/`, and of its finder. */
const Lens = z.string().max(60).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "expected a name of letters, digits, `_` and `-`");

/**
 * What makes a stage a review (specs/review-stage.md). A repository can set only some of it over the
 * preset's; `ReviewConfig` has the values a run uses.
 */
export const ReviewSettings = z.looseObject({
	/** One finder runs per lens. */
	lenses: z
		.array(Lens)
		.min(1)
		.refine((all) => new Set(all).size === all.length, "must each be listed once")
		.optional(),
	/** How many verifiers vote on every finding. */
	verifiers: z.number().int().min(1).max(MAX_VOTES).optional(),
	/** How many of them must agree. */
	quorum: z.number().int().min(1).optional(),
	/** How many times bugs go back to be fixed. */
	max_rounds: z.number().int().min(0).max(5).optional(),
	/** The stage bugs go back to, or `false` when they only become comments. */
	fix: z.union([z.string().min(1), z.literal(false)]).optional(),
	/** Whether finders also report nits. */
	nits: z.boolean().optional(),
});
export type ReviewSettings = z.infer<typeof ReviewSettings>;

/** A review stage's settings, with defaults for what neither the preset nor the repository sets. */
export const ReviewConfig = z.looseObject({
	lenses: z.array(Lens).default(["regressions", "security", "intent", "rules"]),
	verifiers: z.number().default(3),
	quorum: z.number().default(2),
	max_rounds: z.number().default(2),
	fix: z.union([z.string(), z.literal(false)]).default(false),
	nits: z.boolean().default(true),
});
export type ReviewConfig = z.infer<typeof ReviewConfig>;

export const Stage = z.looseObject({
	worker: z.string().optional(),
	inputs: z.string().optional(),
	outputs: z.string().optional(),
	prompt: z.union([z.string(), z.looseObject({ file: z.string() })]).optional(),
	to: z.union([z.string(), z.array(Route)]).optional(),
	/** `steps`: the runner turns the stage's `steps` output into tasks, one per step. Its old name reads as the new one. */
	creates: z
		.string()
		.transform((v) => (v === "linear-sub-issues" ? "steps" : v))
		.optional(),
	/** Overrides the worker's model for this stage. */
	model: z.string().optional(),
	/** Passed to `claude` as `--effort`. */
	effort: Effort.optional(),
	/** The most one run of this stage may cost, whatever is left of the task's budget. */
	budget_usd: BudgetUsd.optional(),
	/** Makes this a review stage, which the runner drives itself (review-run.ts). */
	review: ReviewSettings.optional(),
});
export type Stage = z.infer<typeof Stage>;

/**
 * A repository path rule (specs/blueprint-harness.md, behavior 17): it fails when the pull request
 * touches a file matching `changed` and no file in it matches `require`. Globs match the whole path
 * from the repository root: `*` and `?` stay within one segment, `**` spans any, `{a,b}` is either.
 */
export const Rule = z.looseObject({
	name: z
		.string()
		.max(60)
		.regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, "expected a name of letters, digits, `.`, `_` and `-`"),
	changed: z.array(z.string().min(1)).min(1),
	/** When empty, a change matching `changed` always fails the rule. */
	require: z.array(z.string().min(1)).default([]),
});
export type Rule = z.infer<typeof Rule>;

/**
 * A blueprint as one `factory.yaml` or preset file gives it. A repository's names a `preset`
 * (`presets/<name>.yaml`, default `pipeline`) and may leave the rest to it.
 */
export const Blueprint = z.looseObject({
	preset: z.string().optional(),
	worker: z.string().optional(),
	/** The task's budget; off when unset. */
	budget_usd: BudgetUsd.optional(),
	/** Path rules checked against the pull request after any stage that outputs `pr`. */
	rules: z.array(Rule).optional(),
	start: z.looseObject({ to: z.string() }).optional(),
	stages: z.record(z.string(), Stage).optional(),
});
export type Blueprint = z.infer<typeof Blueprint>;

/** The merged blueprint a run walks. */
export const RunnableBlueprint = z.looseObject({
	preset: z.string().optional(),
	worker: z.string().optional(),
	/** The task's budget; off when unset. */
	budget_usd: BudgetUsd.optional(),
	/** Path rules checked against the pull request after any stage that outputs `pr`. */
	rules: z.array(Rule).optional(),
	start: z.looseObject({ to: z.string() }),
	stages: z.record(z.string(), Stage),
});
export type RunnableBlueprint = z.infer<typeof RunnableBlueprint>;

/** One `factory.yaml` file. An empty file parses as `{}`. */
export const FactoryFile = z.looseObject({
	name: z.string().optional(),
	agentDefaults: z.looseObject({ model: z.string().optional(), effort: Effort.optional() }).optional(),
	blueprint: Blueprint.optional(),
	/** Run traces: `images: true` keeps images in the redacted transcript, which can't be checked for secrets. */
	traces: z.looseObject({ images: z.boolean().optional() }).optional(),
});
export type FactoryFile = z.infer<typeof FactoryFile>;

/** Frontmatter of any definition file: a YAML mapping. */
export const Frontmatter = z.looseObject({});
export type Frontmatter = z.infer<typeof Frontmatter>;

export const WorkerMeta = z.looseObject({ model: z.string().optional() });
export type WorkerMeta = z.infer<typeof WorkerMeta>;

export const AutomationMeta = z.looseObject({
	enabled: z.boolean().optional(),
	triggers: z.array(z.unknown()).optional(),
});
export type AutomationMeta = z.infer<typeof AutomationMeta>;

/** The first trigger of `automations/github-issues`. */
export const IssuesTrigger = z.looseObject({
	filter: z.looseObject({ labels: z.array(z.string()) }),
});

/** The first trigger of `automations/error-monitor`. */
export const ErrorMonitorTrigger = z.looseObject({
	filter: z.looseObject({
		webhook_ids: z.array(z.string()),
		payload: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
	}),
});
