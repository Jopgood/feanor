// `/api` request bodies (the console), parsed after the session check.
import * as z from "zod";
import { Outcome } from "../../../runner/schemas/feedback.ts";
import { MAX_DETAIL } from "../../../runner/schemas/review.ts";
import { OUTPUT_EVENTS } from "../types/integration.ts";

/** `POST /api/repos/:owner/:repo/tasks/:n/(reply|approve|retry|stop)`. Only reply reads `text`. */
export const ActionBody = z.looseObject({ text: z.string().optional() });
export type ActionBody = z.infer<typeof ActionBody>;

/** `POST /api/repos/:owner/:repo/tasks`: New task. The description is markdown. */
export const NewTaskBody = z.looseObject({ title: z.string(), description: z.string().optional() });
export type NewTaskBody = z.infer<typeof NewTaskBody>;

/** `POST /api/repos/:owner/:repo/findings/:review/:seq/outcome`. */
export const OutcomeBody = z.looseObject({ outcome: Outcome, note: z.string().max(MAX_DETAIL).nullish() });
export type OutcomeBody = z.infer<typeof OutcomeBody>;

// ---------- integrations (connections-api.ts) ----------

/** `PUT /api/repos/:owner/:repo/connections`: a scope of one of the user's accounts, and the scope it takes the place of. */
export const ConnectionBody = z.looseObject({
	integration: z.string().min(1),
	account: z.string().min(1),
	scope: z.string().min(1),
	replaces: z.string().optional(),
	/** Whether requests there start tasks; true when left out. */
	input: z.boolean().optional(),
	/** The events to post there; none when left out. */
	outputEvents: z.array(z.enum(OUTPUT_EVENTS)).optional(),
	confirm: z.boolean().optional(),
});
export type ConnectionBody = z.infer<typeof ConnectionBody>;

/** `DELETE /api/repos/:owner/:repo/connections`: one connection by all three, or every one with none. Strict, so a misspelt filter never deletes more. */
export const ConnectionQuery = z
	.strictObject({ integration: z.string().min(1).optional(), account: z.string().min(1).optional(), scope: z.string().min(1).optional() })
	.refine((q) => !q.scope || (q.integration && q.account), { message: "a scope needs its integration and account" });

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

// ---------- Add a project (projects.ts) ----------

/** `POST /api/projects/:owner/:repo/setup-pr/merge`. */
export const MergeBody = z.looseObject({ number: z.number().int().positive() });

/** The two secret names the factory reads. */
export const SECRET_NAMES = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;

/** A sealed box adds a 32-byte public key and a 16-byte MAC, so anything shorter can't be one. */
export const SEALED_OVERHEAD = 48;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * `PUT /api/projects/:owner/:repo/secret`: the value sealed in the browser. Strict, unlike the other
 * schemas, so a body carrying anything else (a plain value) is refused. Error messages never
 * repeat the value.
 */
export const SecretBody = z.strictObject({
	name: z.enum(SECRET_NAMES),
	encrypted_value: z
		.string()
		.regex(BASE64, { message: "encrypted_value must be base64." })
		.refine((v) => Buffer.from(v, "base64").length >= SEALED_OVERHEAD, {
			message: `encrypted_value must be a sealed box of at least ${SEALED_OVERHEAD} bytes.`,
		}),
	key_id: z.string().min(1),
});
export type SecretBody = z.infer<typeof SecretBody>;
