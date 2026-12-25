// A task's Linear issue as it is now, so each run (and a stage mid-run) sees the latest title,
// description, status and comments. Read-only. The issue must be in the workspace the calling
// repository is linked to, and be one of that repository's task issues, or the parent or a
// sub-issue of one.
import { parse } from "../../../../runner/schemas/parse.ts";
import { ownsRef } from "../../data/origins.ts";
import { StatusError } from "../../errors.ts";
import { errorData, logIn } from "../../log.ts";
import { CurrentIssue } from "../../schemas/linear.ts";
import type { CallContext, CurrentRequest, Origin } from "../../types/integration.ts";
import { uploadsIn } from "./attachment.ts";
import { gql } from "./client.ts";
import { LINEAR, linkedConfigs } from "./config.ts";

export const MAX_COMMENTS = 20;

const QUERY = `query($id:String!){issue(id:$id){
	id identifier title description url state{name type} parent{id} children(first:250){nodes{id}}
	comments(last:${MAX_COMMENTS}){nodes{body createdAt user{name} botActor{name}}}
}}`;

export async function reread({ env, access, scope }: CallContext, origin: Origin): Promise<CurrentRequest> {
	const configs = await linkedConfigs(env, access, origin);
	if (!configs.length) throw new StatusError(403, "repository is not linked to a Linear workspace");

	let found: CurrentIssue["issue"] = null;
	let failed: unknown;
	// The task's own workspace first; an issue another workspace holds is an error in this one.
	for (const cfg of configs) {
		try {
			found = parse(CurrentIssue, await gql(cfg.appToken, QUERY, { id: origin.ref }), "Linear issue").issue;
		} catch (e) {
			failed ??= e;
		}
		if (found) break;
	}
	if (!found && failed !== undefined) {
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't read the task's Linear issue for the runner", data: errorData("runner issue", failed) });
		throw new StatusError(502, "linear request failed");
	}
	if (!found) throw new StatusError(404, "issue not found in the linked workspace");
	// Only this repository's task issues, their parents and their sub-issues.
	const related = [found.id, found.parent?.id, ...found.children.nodes.map((c) => c.id)].filter((id): id is string => Boolean(id));
	if (!(await ownsRef(access, env.DB, LINEAR, origin.repo, related))) throw new StatusError(403, "not a task issue of this repository");

	return {
		id: found.id,
		identifier: found.identifier,
		title: found.title,
		description: found.description ?? "",
		url: found.url,
		status: found.state?.name ?? null,
		comments: found.comments.nodes
			.map((c) => ({ author: c.user?.name ?? c.botActor?.name ?? "unknown", createdAt: c.createdAt, body: c.body }))
			.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
		attachments: uploadsIn(found.description ?? "", ...found.comments.nodes.map((c) => c.body)),
	};
}
