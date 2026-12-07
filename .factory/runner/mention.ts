// The one place that knows what "mentioning Feanor" looks like.
// Slack and other tools add their own pattern here later.
import type { Env } from "./types/io.ts";
import type { MentionConfig } from "./types/task.ts";

/** Names that trigger Feanor in plain text. The first is the primary name. */
export const AGENT_NAMES = ["feanor", "factory"];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether `body` mentions Feanor: plain `@feanor` / `@factory` at a word start,
 * or a Linear mention link to the app user (`cfg.appUserId`, when configured).
 * ponytail: the link form is a guess until a real payload is captured: it
 * matches any markdown link or URL that contains the app user's id.
 */
export function isMention(body: unknown, cfg: MentionConfig = {}): boolean {
	if (typeof body !== "string") return false;
	const names = cfg.names ?? AGENT_NAMES;
	if (new RegExp(`(^|\\s)@(${names.map(esc).join("|")})\\b`, "i").test(body))
		return true;
	return Boolean(
		cfg.appUserId &&
			new RegExp(`\\]\\([^)\\s]*${esc(cfg.appUserId)}[^)]*\\)|https://linear\\.app/[^\\s]*${esc(cfg.appUserId)}`).test(
				body,
			),
	);
}

/** Mention config for the runner: from env, so single-tenant deployments need no change. */
export const mentionConfig = (env: Env = process.env): MentionConfig => ({
	appUserId: env.LINEAR_APP_USER_ID || undefined,
});
