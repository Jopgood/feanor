import { githubAuth } from "./config.ts";
import { errorText } from "./errors.ts";
import { logIn, withIds } from "./log.ts";
import type { Access } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { GitHubAuth } from "./types/config.ts";
import type { Env } from "./types/env.ts";

/**
 * Sends a repository_dispatch and returns the response. `target` is the repository (default:
 * GITHUB_REPO), or a repository and the installation token a caller already holds for it.
 * Writes `dispatch.sent` or `dispatch.failed` in `scope` (the caller's source and the task's IDs);
 * GitHub's answer to a refused dispatch goes in the row's `data`, never its message. A token is
 * minted only for a repository `access` can see.
 */
export async function sendDispatch(
	env: Env,
	access: Access,
	event_type: string,
	client_payload: unknown = {},
	target?: string | GitHubAuth,
	scope: LogScope = { ctx: undefined, source: "relay" },
): Promise<Response> {
	let repo = typeof target === "object" ? target.repo : (target ?? env.GITHUB_REPO ?? "");
	const at = (s: LogScope) => withIds(s, { repo });
	const where = () => `${repo}${scope.ids?.issue ? ` #${scope.ids.issue}` : ""}`;
	try {
		const auth = typeof target === "object" ? target : await githubAuth(env, access, target);
		repo = auth.repo;
		const r = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${auth.token}`,
				Accept: "application/vnd.github+json",
				"Content-Type": "application/json",
				"User-Agent": "feanor-relay",
			},
			body: JSON.stringify({ event_type, client_payload }),
		});
		if (r.ok) logIn(env, at(scope), { kind: "dispatch.sent", level: "info", outcome: "ok", message: `Dispatched ${event_type} to ${where()}`, data: { event_type, status: r.status } });
		else
			logIn(env, at(scope), {
				kind: "dispatch.failed", level: "error", outcome: "failed",
				message: `GitHub refused the ${event_type} dispatch to ${where()}`,
				data: { event_type, status: r.status, error: (await r.clone().text().catch(() => "")).slice(0, 300) },
			});
		return r;
	} catch (e) {
		logIn(env, at(scope), { kind: "dispatch.failed", level: "error", outcome: "failed", message: `Couldn't dispatch ${event_type} to ${where()}`, data: { event_type, error: errorText(e).slice(0, 300) } });
		throw e;
	}
}
