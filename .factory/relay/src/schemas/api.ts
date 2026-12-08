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

// ---------- Add a project (projects.ts) ----------

/** `PUT /api/projects/:owner/:repo/link`: a Linear team, or one of its projects. */
export const LinkBody = z.looseObject({
	team: z.string().min(1),
	project: z.string().optional(),
	confirm: z.boolean().optional(),
});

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
