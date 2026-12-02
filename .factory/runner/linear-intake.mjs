// Linear helpers for the runner. Hosted mode posts to Linear through the relay
// (report.mjs); this file only creates a task's delivery-step sub-issues, with
// the workspace app token when the repository has one.
export async function linear(query, variables = {}) {
	const r = await fetch("https://api.linear.app/graphql", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${process.env.LINEAR_APP_TOKEN}`,
		},
		body: JSON.stringify({ query, variables }),
	});
	const json = await r.json();
	if (json.errors) throw new Error(JSON.stringify(json.errors));
	return json.data;
}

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
 * Creates one sub-issue per delivery step under the parent, each blocked by
 * the one before, and returns them in order. This only ever creates children
 * of the issue being worked on: it never edits or deletes an issue, and the
 * requester starts each step.
 */
export async function createStepIssues(parentId, steps, spec) {
	const { issue: parent } = await linear(
		"query($id:String!){issue(id:$id){id identifier url team{id} project{id}}}",
		{ id: parentId },
	);
	const created = [];
	for (const [i, step] of steps.entries()) {
		const { issueCreate } = await linear(
			"mutation($i:IssueCreateInput!){issueCreate(input:$i){issue{id identifier url}}}",
			{
				i: {
					teamId: parent.team.id,
					...(parent.project && { projectId: parent.project.id }),
					parentId: parent.id,
					title: step.title,
					description: stepIssueDescription(parent, step, i, steps.length, spec),
				},
			},
		);
		const issue = issueCreate.issue;
		const before = created.at(-1);
		if (before) {
			await linear(
				"mutation($i:IssueRelationCreateInput!){issueRelationCreate(input:$i){success}}",
				{ i: { issueId: before.id, relatedIssueId: issue.id, type: "blocks" } },
			);
		}
		created.push(issue);
	}
	return created.map(({ identifier, url }, i) => ({
		step: i + 1,
		title: steps[i].title,
		identifier,
		url,
	}));
}
