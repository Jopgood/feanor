import { FACTORY_EVENT } from "../../runner/schemas/factory-event.ts";
import type { FactoryEventPayload } from "../../runner/schemas/factory-event.ts";
import { githubAuth } from "./config.ts";
import { errorText } from "./errors.ts";
import { integrations } from "./integrations/index.ts";
import { logIn, withIds } from "./log.ts";
import type { Access } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { GitHubAuth } from "./types/config.ts";
import type { Env } from "./types/env.ts";
import type { FactoryEvent } from "./types/integration.ts";

/** GitHub refuses a payload over 64 KB. The runner finds an item's own files again when it rereads it. */
const MAX_ATTACHMENTS = 50;

/**
 * The `factory-event` dispatch for `event`, which the runner reads. A stop names its tracking issue
 * only in `origin`: the caller workflow names a run after the payload's `issue`, and a stop's own run
 * must not look like one of the task's, which a stop cancels and which make a task `running`.
 */
export function dispatchFor(env: Env, event: FactoryEvent): { event_type: string; client_payload: FactoryEventPayload } {
	const { kind, origin, via, author, text, attachments, item } = event;
	const { integration, issue, ref, session, thread } = origin;
	if (!issue) throw new Error("the event's task has no tracking issue");
	const known = integrations(env).get(integration);
	const { converse = false, reread = false, steps = false } = known?.can ?? {};
	return {
		event_type: FACTORY_EVENT,
		client_payload: {
			...(kind !== "stop" && { issue }),
			kind,
			origin: { integration, displayName: known?.displayName ?? integration, can: { converse, reread, steps }, issue, ref, session, thread },
			via,
			author,
			text,
			attachments: attachments.slice(0, MAX_ATTACHMENTS),
			item: item && { ...item },
		},
	};
}

/** How a dispatch's activity row names it: `factory-event` says little without the event's kind. */
export const dispatchRow = (event_type: string, event?: FactoryEvent["kind"]): { name: string; data: { event_type: string; event?: string } } =>
	event ? { name: `${event_type} (${event})`, data: { event_type, event } } : { name: event_type, data: { event_type } };

/**
 * Sends a repository_dispatch and returns the response. `target` is the repository (default:
 * GITHUB_REPO), or a repository and the installation token a caller already holds for it.
 * Writes `dispatch.sent` or `dispatch.failed` in `scope` (the caller's source and the task's IDs);
 * GitHub's answer to a refused dispatch goes in the row's `data`, never its message. A token is
 * minted only for a repository `access` can see. `event` is a `factory-event`'s kind, for the rows.
 */
export async function sendDispatch(
	env: Env,
	access: Access,
	event_type: string,
	client_payload: unknown = {},
	target?: string | GitHubAuth,
	scope: LogScope = { ctx: undefined, source: "relay" },
	event?: FactoryEvent["kind"],
): Promise<Response> {
	let repo = typeof target === "object" ? target.repo : (target ?? env.GITHUB_REPO ?? "");
	const at = (s: LogScope) => withIds(s, { repo });
	const where = () => `${repo}${scope.ids?.issue ? ` #${scope.ids.issue}` : ""}`;
	const { name, data } = dispatchRow(event_type, event);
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
		if (r.ok) logIn(env, at(scope), { kind: "dispatch.sent", level: "info", outcome: "ok", message: `Dispatched ${name} to ${where()}`, data: { ...data, status: r.status } });
		else
			logIn(env, at(scope), {
				kind: "dispatch.failed", level: "error", outcome: "failed",
				message: `GitHub refused the ${name} dispatch to ${where()}`,
				data: { ...data, status: r.status, error: (await r.clone().text().catch(() => "")).slice(0, 300) },
			});
		return r;
	} catch (e) {
		logIn(env, at(scope), { kind: "dispatch.failed", level: "error", outcome: "failed", message: `Couldn't dispatch ${name} to ${where()}`, data: { ...data, error: errorText(e).slice(0, 300) } });
		throw e;
	}
}
