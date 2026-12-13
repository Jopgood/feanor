// `GET /runner/issue?id=<Linear issue id>` (hosted mode): a task's Linear issue
// as it is now, so each run (and a stage mid-run) sees the latest title,
// description, status and comments. Read-only. The caller is authenticated by
// its Actions OIDC token; the issue must be in the workspace its repository is
// linked to, and be one of that repository's task issues, or the parent or a
// sub-issue of one.
import { parse } from "../../runner/schemas/parse.ts";
import type { LinearIssue } from "../../runner/schemas/relay.ts";
import { agentConfig, linkedOrg } from "./config.ts";
import { first } from "./db.ts";
import { errorData, logIn } from "./log.ts";
import { gql } from "./linear-agent.ts";
import { AnyRow } from "./schemas/d1.ts";
import { CurrentIssue } from "./schemas/linear.ts";
import type { LogScope } from "./types/activity.ts";
import type { Env } from "./types/env.ts";

const text = (s: string, status = 200) => new Response(s, { status });

export const MAX_COMMENTS = 20;

const QUERY = `query($id:String!){issue(id:$id){
	id identifier title description url state{name type} parent{id} children(first:250){nodes{id}}
	comments(last:${MAX_COMMENTS}){nodes{body createdAt user{name} botActor{name}}}
}}`;

export async function handleIssue(request: Request, env: Env, scope: LogScope, repo: string): Promise<Response> {
	const id = new URL(request.url).searchParams.get("id")?.trim() ?? "";
	if (!id || id.length > 100) return text("bad request", 400);
	const link = await linkedOrg(env, repo);
	const cfg = link && (await agentConfig(env, link.linear_org_id));
	if (!cfg?.appToken) return text("repository is not linked to a Linear workspace", 403);

	let found: CurrentIssue["issue"];
	try {
		found = parse(CurrentIssue, await gql(cfg.appToken, QUERY, { id }), "Linear issue").issue;
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't read the task's Linear issue for the runner", data: errorData("runner issue", e) });
		return text("linear request failed", 502);
	}
	if (!found) return text("issue not found in the linked workspace", 404);
	// Only this repository's task issues, their parents and their sub-issues.
	const related = [found.id, found.parent?.id, ...found.children.nodes.map((c) => c.id)].filter(Boolean);
	const own = await first(
		AnyRow,
		env.DB.prepare("SELECT 1 FROM sessions WHERE repo = ? AND linear_issue_id IN (SELECT value FROM json_each(?)) LIMIT 1").bind(
			repo,
			JSON.stringify(related),
		),
		"sessions",
	);
	if (!own) return text("not a task issue of this repository", 403);

	const out: LinearIssue = {
		id: found.id,
		identifier: found.identifier,
		title: found.title,
		description: found.description ?? "",
		url: found.url,
		status: found.state?.name ?? null,
		comments: found.comments.nodes
			.map((c) => ({ author: c.user?.name ?? c.botActor?.name ?? "unknown", createdAt: c.createdAt, body: c.body }))
			.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
	};
	return Response.json(out, { headers: { "cache-control": "no-store" } });
}
