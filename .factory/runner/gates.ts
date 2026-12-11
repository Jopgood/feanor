// The gates the runner enforces, whatever the prompt says (specs/blueprint-harness.md, behaviors 10–16).
// Pure functions; run-stage.ts applies them around `chooseNext`.
import type { MergedPull } from "./schemas/github.ts";
import type { TaskState, ThreadEntry } from "./schemas/state.ts";
import type { MergeFound } from "./types/gates.ts";

/** What the requester replies, or the console's Approve button sends, to approve. */
export const APPROVAL_REPLY = "approved";

/** The option offered with an approval request. */
export const APPROVE_OPTION = { label: "Approve", reply: APPROVAL_REPLY };

/** True when `text` is "approved" once capitals, punctuation and spaces are ignored. */
export function isApproval(text: string): boolean {
	return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") === APPROVAL_REPLY;
}

// Requester entries carry who sent them: `@login: …` (GitHub), `Name (in console): …`, `Name (in Linear): …`.
const SENDER = /^(?:@[^\s:]+|[^\n]*? \(in (?:console|Linear)\)): /;

/** A requester entry's reply without its sender. */
export const replyText = (entry: Pick<ThreadEntry, "text">): string => entry.text.replace(SENDER, "");

/**
 * True when the newest requester entry after `stage` last waited is an explicit approval.
 * A stage that never posted to the thread has never waited, so nothing approves it yet.
 */
export function approvalGiven(state: Pick<TaskState, "thread">, stage: string): boolean {
	const thread = state.thread ?? [];
	const asked = thread.findLastIndex((e) => e.from === `factory/${stage}`);
	if (asked < 0) return false;
	const reply = thread.slice(asked + 1).findLast((e) => e.from === "requester");
	return reply !== undefined && isApproval(replyText(reply));
}

/**
 * Compares the default branch's head before and after a run, and picks the pull requests merged
 * during it by `bot` (any Bot account when `bot` is unknown). A moved head that another account's
 * merge explains (its merge commit is the new head) is not the factory's. Null when nothing was found.
 */
export function detectMerge(before: string, after: string, merged: readonly MergedPull[], bot: string | null): MergeFound | null {
	const byBot = (p: MergedPull) => (bot ? p.merged_by?.login === bot : p.merged_by?.type === "Bot");
	const pulls = merged.filter(byBot);
	const explained = merged.some((p) => !byBot(p) && p.merge_commit_sha === after);
	const commit = before && after && before !== after && !explained ? after : null;
	return commit || pulls.length ? { commit, pulls } : null;
}

/** The requester's message when a merge is found. */
export function mergeMessage(found: MergeFound, branch: string, repo: string): string {
	const lines = [
		...(found.commit ? [`- \`${branch}\` moved to ${repo ? `https://github.com/${repo}/commit/${found.commit}` : found.commit} during this run.`] : []),
		...found.pulls.map((p) => `- Pull request ${p.html_url ?? `#${p.number}`} was merged by \`${p.merged_by?.login ?? "the factory"}\`.`),
	];
	return `The factory never merges, so this task has stopped. It found a change to the default branch made while the stage ran:\n\n${lines.join("\n")}\n\nNothing was reverted. Check the change, then mention the factory to restart the task.`;
}

/** The requester's message when a route needs approval the requester hasn't given. */
export function approvalMessage(stage: string, route: string, worker: string): string {
	const said = worker.trim() ? `\n\nThe stage said:\n\n${worker.trim()}` : "";
	return `\`${stage}\` wants to go on to \`${route}\`, which needs your approval. Reply "${APPROVAL_REPLY}" (or press Approve) to go on. Any other reply is feedback, and \`${stage}\` runs again on it.${said}`;
}
