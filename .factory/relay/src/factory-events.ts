// Turns an integration's `FactoryEvent` into a run: the core's side of `Integration.webhook`.
import { cancelRunsWith } from "./api.ts";
import { githubAuth } from "./config.ts";
import { dispatchFor, sendDispatch } from "./dispatch.ts";
import type { Access } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { GitHubAuth } from "./types/config.ts";
import type { Env } from "./types/env.ts";
import type { FactoryEvent } from "./types/integration.ts";

/** Dispatches `event` to its repository; a stop also cancels the task's runs. Throws when it couldn't. */
export async function sendEvent(env: Env, access: Access, event: FactoryEvent, scope: LogScope, auth?: GitHubAuth): Promise<void> {
	const { repo, issue } = event.origin;
	const { event_type, client_payload } = dispatchFor(env, event);
	const r = await sendDispatch(env, access, event_type, client_payload, auth ?? repo, scope, event.kind);
	if (!r.ok) throw new Error(`dispatch ${r.status}`);
	if (event.kind !== "stop") return;
	// The stop's run marks the task stopped; cancelling the runs halts spend now.
	const { token } = await githubAuth(env, access, repo);
	await cancelRunsWith(token, repo, issue);
}
