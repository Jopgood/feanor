// A task's delivery steps as Linear sub-issues, created with the workspace's app token, so the
// repository holds no Linear credential. The parent must be visible to the app token of the workspace
// the calling repository is linked to.
import { parse } from "../../../../runner/schemas/parse.ts";
import { StatusError } from "../../errors.ts";
import { errorData, logIn } from "../../log.ts";
import { IssueCreated, ParentIssue } from "../../schemas/linear.ts";
import type { ParentIssue as Parent } from "../../schemas/linear.ts";
import type { CallContext, Origin, StepRef, StepTask } from "../../types/integration.ts";
import { gql } from "./client.ts";
import { linkedConfig } from "./config.ts";

/**
 * The description of one delivery step's sub-issue. It carries what the step's
 * own factory run needs: that the spec is approved, where it is, and which
 * step to build, so triage sends it straight to implement.
 */
export function stepIssueDescription(
	parent: Pick<Parent, "identifier" | "url">,
	step: Pick<StepTask, "description">,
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
export async function mirrorSteps({ env, access, scope }: CallContext, origin: Origin, steps: StepTask[]): Promise<StepRef[]> {
	const cfg = await linkedConfig(env, access, origin.repo);
	if (!cfg?.appToken) throw new StatusError(403, "repository is not linked to a Linear workspace");

	try {
		const { issue: parent } = parse(
			ParentIssue,
			await gql(cfg.appToken, "query($id:String!){issue(id:$id){id identifier url team{id} project{id}}}", { id: origin.ref }),
			"Linear parent issue",
		);
		if (!parent) throw new StatusError(403, "issue not found in the linked workspace");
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
						description: stepIssueDescription(parent, step, i, steps.length, step.spec),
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
		return created.map(({ identifier, url }, i) => ({ step: i + 1, title: steps[i]?.title ?? "", identifier, url }));
	} catch (e) {
		if (e instanceof StatusError) throw e;
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't create the sub-issues in Linear", data: errorData("runner sub-issues", e) });
		throw new StatusError(502, "linear request failed");
	}
}
