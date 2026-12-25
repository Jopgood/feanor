// A task's delivery steps as Linear sub-issues, created with the workspace's app token, so the
// repository holds no Linear credential. The parent must be visible to the app token of the workspace
// the calling repository is linked to.
import { parse } from "../../../../runner/schemas/parse.ts";
import { StatusError } from "../../errors.ts";
import { errorData, logIn } from "../../log.ts";
import { IssueCreated, ParentIssue } from "../../schemas/linear.ts";
import type { ParentIssue as Parent } from "../../schemas/linear.ts";
import type { CallContext, Origin, StepRef, StepTask } from "../../types/integration.ts";
import { attachIssue, gql } from "./client.ts";
import { linkedConfigs } from "./config.ts";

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
 * before, and returns them in order. One that a step already has is kept. A step's
 * tracking issue is attached to its sub-issue. It only creates children of the parent:
 * it never edits or deletes an issue.
 */
export async function mirrorSteps({ env, access, scope }: CallContext, origin: Origin, steps: StepTask[], made?: (ref: StepRef) => Promise<void>): Promise<StepRef[]> {
	const [cfg] = await linkedConfigs(env, access, origin);
	if (!cfg) throw new StatusError(403, "repository is not linked to a Linear workspace");

	try {
		const { issue: parent } = parse(
			ParentIssue,
			await gql(cfg.appToken, "query($id:String!){issue(id:$id){id identifier url team{id} project{id}}}", { id: origin.ref }),
			"Linear parent issue",
		);
		if (!parent) throw new StatusError(403, "issue not found in the linked workspace");
		const created: StepRef[] = [];
		let before: string | null = null;
		for (const [i, step] of steps.entries()) {
			if (step.ref) {
				before = step.ref;
				continue;
			}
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
			const { id, identifier, url } = issueCreate.issue;
			const ref: StepRef = { step: i + 1, title: step.title, ref: id, identifier, url };
			created.push(ref);
			await made?.(ref);
			if (before)
				await gql(
					cfg.appToken,
					"mutation($i:IssueRelationCreateInput!){issueRelationCreate(input:$i){success}}",
					{ i: { issueId: before, relatedIssueId: id, type: "blocks" } },
				);
			if (step.issue) await attachIssue(cfg.appToken, id, step.issue);
			before = id;
		}
		return created;
	} catch (e) {
		if (e instanceof StatusError) throw e;
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't create the sub-issues in Linear", data: errorData("runner sub-issues", e) });
		throw new StatusError(502, "linear request failed");
	}
}
