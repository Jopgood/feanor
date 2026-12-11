import { githubAuth } from "./config.ts";
import type { GitHubAuth } from "./types/config.ts";
import type { Env } from "./types/env.ts";

/**
 * Sends a repository_dispatch and returns the response. `target` is the repository (default:
 * GITHUB_REPO), or a repository and the installation token a caller already holds for it.
 */
export async function sendDispatch(env: Env, event_type: string, client_payload: unknown = {}, target?: string | GitHubAuth): Promise<Response> {
	const { repo, token } = typeof target === "object" ? target : await githubAuth(env, target);
	const r = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "application/vnd.github+json",
			"Content-Type": "application/json",
			"User-Agent": "feanor-relay",
		},
		body: JSON.stringify({ event_type, client_payload }),
	});
	if (!r.ok) console.log(`dispatch ${event_type}: ${r.status} ${await r.text()}`);
	return r;
}
