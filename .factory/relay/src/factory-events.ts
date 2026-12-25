// Turns an integration's `FactoryEvent` into a run: the core's side of `Integration.webhook`.
//
// The runner reads one `factory-event` dispatch from step 2 of specs/integrations.md on. Until then
// this sends the dispatches it reads today, with their payloads unchanged.
import { cancelRunsWith } from "./api.ts";
import { githubAuth } from "./config.ts";
import { sendDispatch } from "./dispatch.ts";
import type { Access } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { GitHubAuth } from "./types/config.ts";
import type { Env } from "./types/env.ts";
import type { FactoryEvent } from "./types/integration.ts";

/** The `repository_dispatch` the runner reads for `event`. Throws for one it can't read yet. */
export function dispatchFor(event: FactoryEvent): { event_type: string; client_payload: Record<string, unknown> } {
	const { kind, origin, author, text, item } = event;
	const { issue } = origin;
	if (kind === "stop") return { event_type: "console-stop", client_payload: { issue, actor: author } };
	if (origin.integration === "linear" && item && (kind === "requested" || kind === "replied"))
		return {
			event_type: "linear-agent",
			client_payload: {
				issue,
				session: origin.session,
				action: kind === "requested" ? "created" : "prompted",
				author,
				reply: text,
				linear: { id: origin.ref, identifier: item.label, url: item.url, title: item.title, description: item.description, creator: item.author },
			},
		};
	throw new Error(`the runner reads no ${kind} event from ${origin.integration} yet`);
}

/** Dispatches `event` to its repository; a stop also cancels the task's runs. Throws when it couldn't. */
export async function sendEvent(env: Env, access: Access, event: FactoryEvent, scope: LogScope, auth?: GitHubAuth): Promise<void> {
	const { repo, issue } = event.origin;
	const { event_type, client_payload } = dispatchFor(event);
	const r = await sendDispatch(env, access, event_type, client_payload, auth ?? repo, scope);
	if (!r.ok) throw new Error(`dispatch ${r.status}`);
	if (event.kind !== "stop") return;
	// console-stop marks the task stopped; cancelling the runs halts spend now.
	const { token } = await githubAuth(env, access, repo);
	await cancelRunsWith(token, repo, issue);
}
