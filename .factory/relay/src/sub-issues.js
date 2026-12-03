// `POST /runner/sub-issues` (hosted mode): creates a task's delivery-step
// sub-issues with the workspace's app token, so the repository holds no Linear
// credential. The caller is authenticated by its Actions OIDC token; the parent
// must be visible to the app token of the workspace the repository is linked to.
import { agentConfig } from "./config.js";
import { gql } from "./linear-agent.js";

const MAX_STEPS = 20;
const text = (s, status = 200) => new Response(s, { status });

/**
 * The description of one delivery step's sub-issue. It carries what the step's
 * own factory run needs: that the spec is approved, where it is, and which
 * step to build, so triage sends it straight to implement.
 */
export function stepIssueDescription(parent, step, index, total, spec) {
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
export async function handleSubIssues(env, repo, body) {
	let p;
	try {
		p = JSON.parse(body);
	} catch {
		return text("bad request", 400);
	}
	const steps = p?.steps;
	if (
		typeof p?.issue !== "string" ||
		!p.issue ||
		(p.spec !== undefined && typeof p.spec !== "string") ||
		!Array.isArray(steps) ||
		!steps.length ||
		steps.length > MAX_STEPS ||
		steps.some((s) => typeof s?.title !== "string" || !s.title.trim() || (s.description !== undefined && typeof s.description !== "string"))
	)
		return text("bad request", 400);

	const link = await env.DB.prepare("SELECT linear_org_id FROM links WHERE repo = ?").bind(repo).first();
	const cfg = link && (await agentConfig(env, link.linear_org_id));
	if (!cfg?.appToken) return text("repository is not linked to a Linear workspace", 403);

	try {
		const { issue: parent } = await gql(
			cfg.appToken,
			"query($id:String!){issue(id:$id){id identifier url team{id} project{id}}}",
			{ id: p.issue },
		);
		if (!parent) return text("issue not found in the linked workspace", 403);
		const created = [];
		for (const [i, step] of steps.entries()) {
			const { issueCreate } = await gql(
				cfg.appToken,
				"mutation($i:IssueCreateInput!){issueCreate(input:$i){issue{id identifier url}}}",
				{
					i: {
						teamId: parent.team.id,
						...(parent.project && { projectId: parent.project.id }),
						parentId: parent.id,
						title: step.title,
						description: stepIssueDescription(parent, step, i, steps.length, p.spec),
					},
				},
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
		return Response.json(created.map(({ identifier, url }, i) => ({ step: i + 1, title: steps[i].title, identifier, url })));
	} catch (e) {
		console.log(`runner sub-issues ${repo}: ${e.message}`);
		return text("linear request failed", 502);
	}
}
