// `/api` request bodies (the console), parsed after the session check.
import * as z from "zod";

/** `POST /api/repos/:owner/:repo/tasks/:n/(reply|approve|retry|stop)`. Only reply reads `text`. */
export const ActionBody = z.looseObject({ text: z.string().optional() });
export type ActionBody = z.infer<typeof ActionBody>;

// ---------- definition files the console API reads from the repository ----------

/** `workers/<name>/worker.md` frontmatter, as the console shows it. */
export const WorkerFrontmatter = z.looseObject({ model: z.string().optional(), description: z.string().optional() });

/** `automations/<name>/automation.md` frontmatter, as the console shows it. */
export const AutomationFrontmatter = z.looseObject({
	displayName: z.string().optional(),
	enabled: z.boolean().optional(),
	triggers: z.array(z.unknown()).optional(),
});

/** An automation's first trigger. */
export const Trigger = z.looseObject({ provider: z.string().optional(), event: z.string().optional() });
