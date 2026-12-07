import { githubAuth } from "./config.ts";
import type { Env } from "./types/env.ts";

/** Sends a repository_dispatch to the factory's repo (default: GITHUB_REPO); returns the response. */
export async function sendDispatch(env: Env, event_type: string, client_payload: unknown = {}, repo?: string): Promise<Response> {
	const { repo: target, token } = await githubAuth(env, repo);
	const r = await fetch(`https://api.github.com/repos/${target}/dispatches`, {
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
