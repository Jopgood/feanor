// The factory definition: `factory.yaml` and the frontmatter of worker and automation files.
import * as z from "zod";

/** `claude --effort` levels. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const Effort = z.enum(EFFORTS);
export type Effort = z.infer<typeof Effort>;

/** Gates a route can carry. `approval`: the runner takes it only after the requester's explicit approval. */
export const Gate = z.literal("approval");
export type Gate = z.infer<typeof Gate>;

export const Route = z.looseObject({ stage: z.string(), when: z.string().optional(), gate: Gate.optional() });
export type Route = z.infer<typeof Route>;

export const Stage = z.looseObject({
	worker: z.string().optional(),
	inputs: z.string().optional(),
	outputs: z.string().optional(),
	prompt: z.union([z.string(), z.looseObject({ file: z.string() })]).optional(),
	to: z.union([z.string(), z.array(Route)]).optional(),
	creates: z.string().optional(),
	/** Overrides the worker's model for this stage. */
	model: z.string().optional(),
	/** Passed to `claude` as `--effort`. */
	effort: Effort.optional(),
});
export type Stage = z.infer<typeof Stage>;

/**
 * A blueprint as one `factory.yaml` or preset file gives it. A repository's names a `preset`
 * (`presets/<name>.yaml`, default `pipeline`) and may leave the rest to it.
 */
export const Blueprint = z.looseObject({
	preset: z.string().optional(),
	worker: z.string().optional(),
	start: z.looseObject({ to: z.string() }).optional(),
	stages: z.record(z.string(), Stage).optional(),
});
export type Blueprint = z.infer<typeof Blueprint>;

/** The merged blueprint a run walks. */
export const RunnableBlueprint = z.looseObject({
	preset: z.string().optional(),
	worker: z.string().optional(),
	start: z.looseObject({ to: z.string() }),
	stages: z.record(z.string(), Stage),
});
export type RunnableBlueprint = z.infer<typeof RunnableBlueprint>;

/** One `factory.yaml` file. An empty file parses as `{}`. */
export const FactoryFile = z.looseObject({
	name: z.string().optional(),
	agentDefaults: z.looseObject({ model: z.string().optional(), effort: Effort.optional() }).optional(),
	blueprint: Blueprint.optional(),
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
