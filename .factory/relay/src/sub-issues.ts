// `POST /runner/sub-issues` (hosted mode): creates a task's delivery-step
// sub-issues with the workspace's app token, so the repository holds no Linear
// credential. The caller is authenticated by its Actions OIDC token; the parent
// must be visible to the app token of the workspace the repository is linked to.
import { parse } from "../../runner/schemas/parse.ts";
import type { SubIssue } from "../../runner/schemas/relay.ts";
import { parseBody } from "./body.ts";
import { agentConfig } from "./config.ts";
import { linkedOrg } from "./data/linear.ts";
import { errorData, logIn } from "./log.ts";
import { gql } from "./linear-agent.ts";
import { IssueCreated, ParentIssue } from "./schemas/linear.ts";
import type { ParentIssue as Parent } from "./schemas/linear.ts";
import { SubIssuesBody } from "./schemas/runner.ts";
import type { Step } from "./schemas/runner.ts";
import type { RunAccess } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { Env } from "./types/env.ts";

const text = (s: string, status = 200) => new Response(s, { status });

/**
 * The description of one delivery step's sub-issue. It carries what the step's
 * own factory run needs: that the spec is approved, where it is, and which
 * step to build, so triage sends it straight to implement.
 */
export function stepIssueDescription(
	parent: Pick<Parent, "identifier" | "url">,
	step: Pick<Step, "description">,
	index: number,
	total: number,
	spec: string | undefined,
): string {
	return [
		`Step ${index + 1} of ${total} of ${parent.identifier} (${parent.url}).`,
		"",
		`The spec is approved${spec ? `: \`${spec}\`` : ""}. Implement only this step, in its own pull request. It needs no new spec.`,
		"",
		step.description?.trim() || "",
	]
		.join("\n")
		.trim();
}

/**
 * Creates one sub-issue per step under the parent, each blocked by the one
 * before, and returns them in order. It only creates children of the parent:
 * it never edits or deletes an issue.
 */
export async function handleSubIssues(env: Env, scope: LogScope, access: RunAccess, body: string): Promise<Response> {
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return text("bad request", 400);
	}
	const p = parseBody(SubIssuesBody, json, "runner sub-issues");
	const steps = p.steps;

	const link = await linkedOrg(access, env.DB, access.repo);
	const cfg = link && (await agentConfig(env, link.linear_org_id));
	if (!cfg?.appToken) return text("repository is not linked to a Linear workspace", 403);

	try {
		const { issue: parent } = parse(
			ParentIssue,
			await gql(cfg.appToken, "query($id:String!){issue(id:$id){id identifier url team{id} project{id}}}", { id: p.issue }),
			"Linear parent issue",
		);
		if (!parent) return text("issue not found in the linked workspace", 403);
		const created: { id: string; identifier: string; url?: string | undefined }[] = [];
		for (const [i, step] of steps.entries()) {
			const { issueCreate } = parse(
				IssueCreated,
				await gql(cfg.appToken, "mutation($i:IssueCreateInput!){issueCreate(input:$i){issue{id identifier url}}}", {
					i: {
						teamId: parent.team.id,
						...(parent.project && { projectId: parent.project.id }),
						parentId: parent.id,
						title: step.title,
						description: stepIssueDescription(parent, step, i, steps.length, p.spec),
					},
				}),
				"Linear created issue",
			);
			const issue = issueCreate.issue;
			const before = created.at(-1);
			if (before)
				await gql(
					cfg.appToken,
					"mutation($i:IssueRelationCreateInput!){issueRelationCreate(input:$i){success}}",
					{ i: { issueId: before.id, relatedIssueId: issue.id, type: "blocks" } },
				);
			created.push(issue);
		}
		const out: SubIssue[] = created.map(({ identifier, url }, i) => ({ step: i + 1, title: steps[i]?.title ?? "", identifier, url }));
		return Response.json(out);
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't create the sub-issues in Linear", data: errorData("runner sub-issues", e) });
		return text("linear request failed", 502);
	}
}
