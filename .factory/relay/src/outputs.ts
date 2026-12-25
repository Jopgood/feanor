// Output events (specs/integrations.md, behavior 6): what the connections of a repository that chose
// an event are told about its tasks. Each gets a short message with links to the task in the console
// and in its origin, through its integration's `announce`. Nobody answers there: questions are
// answered in the origin or the console. The runner sends its events here (`POST /runner/event`), and
// the watchdog its flags.
import { taskRef } from "./data/activity.ts";
import { findConnection, outputsFor } from "./data/connections.ts";
import { originOf } from "./data/origins.ts";
import { integrations } from "./integrations/index.ts";
import { errorData, logIn, withIds } from "./log.ts";
import { taskPage } from "./step-tasks.ts";
import type { CallContext, Integration, OutputEvent, OutputKind, RowLink } from "./types/integration.ts";

const TEXTS: Record<OutputKind, (task: string) => string> = {
	question: (task) => `Feanor has a question on ${task}.`,
	pull_request_ready: (task) => `A pull request for ${task} is ready for review.`,
	task_done: (task) => `${task} is done.`,
	task_failed: (task) => `${task} failed.`,
	watchdog: (task) => `${task} may be stuck: its run or its request got no answer.`,
};

/** The task in its origin: its item's page when the relay kept it, else its name there. */
async function originLink({ env, access }: CallContext, registry: ReadonlyMap<string, Integration>, repo: string, issue: number): Promise<RowLink | null> {
	const origin = await originOf(access, env.DB, repo, issue);
	const integration = origin?.integration ?? "github";
	const external_ref = origin ? ((await taskRef(access, env.DB, repo, issue))?.external_ref ?? null) : null;
	return registry.get(integration)?.describe({ integration, repo, issue, external_ref, url: origin?.url ?? null }) ?? null;
}

/**
 * Tells every connection of `repo` that chose `kind`, at once, and gives how many were told. It never
 * throws: a connection that can't be told is a `warn` row, and changes nothing for the task.
 */
export async function announce(call: CallContext, repo: string, issue: number, kind: OutputKind, pullRequest: string | null = null, registry: ReadonlyMap<string, Integration> = integrations(call.env)): Promise<number> {
	const { env, access } = call;
	const scope = withIds(call.scope, { repo, issue });
	const failed = (what: string, e: unknown) => logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: `Couldn't tell ${what} about ${repo} #${issue}`, data: errorData(`output ${kind}`, e) });
	try {
		const routes = await outputsFor(access, env.DB, repo, kind);
		if (!routes.length) return 0;
		const origin = await originLink(call, registry, repo, issue);
		const told = await Promise.all(
			routes.map(async (r) => {
				const integration = registry.get(r.integration);
				if (!integration?.announce) return false;
				try {
					const connection = await findConnection(env.DB, r);
					if (!connection) return false;
					const event: OutputEvent = { kind, repo, issue, text: TEXTS[kind](`${repo} #${issue}`), url: taskPage(r.console ?? "", repo, issue), origin, pullRequest };
					await integration.announce(env, connection, r.scope, event);
					return true;
				} catch (e) {
					failed(integration.displayName, e);
					return false;
				}
			}),
		);
		return told.filter(Boolean).length;
	} catch (e) {
		failed("the output connections", e);
		return 0;
	}
}
