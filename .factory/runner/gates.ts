// The gates the runner enforces, whatever the prompt says (specs/blueprint-harness.md, behaviors 10–24).
// Pure functions; run-stage.ts applies them around `chooseNext`.
import type { Rule } from "./schemas/blueprint.ts";
import type { MergedPull } from "./schemas/github.ts";
import type { TaskState, ThreadEntry } from "./schemas/state.ts";
import type { BudgetCheck, MergeFound, RuleFailure } from "./types/gates.ts";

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
 * The newest requester reply (without its sender) after `stage` last posted to the thread, or null.
 * A stage that never posted has never waited, so no reply is for it yet.
 */
export function replyTo(state: Pick<TaskState, "thread">, stage: string): string | null {
	const thread = state.thread ?? [];
	const asked = thread.findLastIndex((e) => e.from === `factory/${stage}`);
	if (asked < 0) return null;
	const reply = thread.slice(asked + 1).findLast((e) => e.from === "requester");
	return reply === undefined ? null : replyText(reply);
}

/** True when the newest requester entry after `stage` last waited is an explicit approval. */
export function approvalGiven(state: Pick<TaskState, "thread">, stage: string): boolean {
	const reply = replyTo(state, stage);
	return reply !== null && isApproval(reply);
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

// ---------- repository rules (behaviors 17–19) ----------

// A glob as a regular expression over a whole path from the repository root. `*` and `?` match
// within one path segment, `**` any number of segments (so `a/**/b` includes `a/b`), and `{x,y}`
// either alternative. Dots are ordinary characters, so `**/*.yml` matches `.github/ci.yml`. A
// trailing `/` means everything under the folder. A leading `/` is ignored.
export function globRegExp(glob: string): RegExp {
	let g = glob.trim().replace(/^\/+/, "");
	if (g.endsWith("/")) g += "**";
	let out = "";
	let depth = 0;
	for (let i = 0; i < g.length; i++) {
		const c = g[i] ?? "";
		if (c === "*" && g[i + 1] === "*") {
			const slash = g[i + 2] === "/";
			out += slash ? "(?:.*/)?" : ".*";
			i += slash ? 2 : 1;
		} else if (c === "*") out += "[^/]*";
		else if (c === "?") out += "[^/]";
		else if (c === "{") {
			depth++;
			out += "(?:";
		} else if (c === "}" && depth > 0) {
			depth--;
			out += ")";
		} else if (c === "," && depth > 0) out += "|";
		else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	// An unclosed `{` is taken literally rather than failing the check.
	if (depth > 0) return new RegExp(`^${g.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
	return new RegExp(`^${out}$`);
}

/** True when `path` matches any of `globs`. */
export const matchesAny = (path: string, globs: readonly string[]): boolean => globs.some((g) => globRegExp(g).test(path));

/**
 * The rules a pull request's changed files break: a rule fails when a file matches one of its
 * `changed` globs and no file matches one of its `require` globs. Each failure lists the files that
 * triggered it.
 */
export function checkRules(rules: readonly Rule[], files: readonly string[]): RuleFailure[] {
	return rules.flatMap((rule) => {
		const triggered = files.filter((f) => matchesAny(f, rule.changed));
		if (!triggered.length || files.some((f) => matchesAny(f, rule.require))) return [];
		return [{ rule: rule.name, files: triggered, require: rule.require }];
	});
}

const MAX_LISTED = 20;

/** The requester's message when a pull request breaks the repository's rules. */
export function ruleMessage(failures: readonly RuleFailure[], stage: string, pr: string, worker: string): string {
	const items = failures.map((f) => {
		const shown = f.files.slice(0, MAX_LISTED).map((p) => `\`${p}\``).join(", ");
		const more = f.files.length > MAX_LISTED ? ` and ${f.files.length - MAX_LISTED} more` : "";
		const need = f.require.length ? `, and no changed file matches ${f.require.map((g) => `\`${g}\``).join(" or ")}` : ", which this rule doesn't allow";
		return `- **\`${f.rule}\`**: ${shown}${more} changed${need}.`;
	});
	const said = worker.trim() ? `\n\nThe stage said:\n\n${worker.trim()}` : "";
	return `The pull request ${pr} breaks the repository's rules, so \`${stage}\` is waiting:\n\n${items.join("\n")}\n\nReply to run \`${stage}\` again: it sees this failure and your reply.${said}`;
}

// ---------- budget (behaviors 21–24) ----------

/** The reply that stops a task waiting on its budget. */
export const STOP_REPLY = "stop";

/** True when `text` is "stop" once capitals, punctuation and spaces are ignored. */
export const isStop = (text: string): boolean => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") === STOP_REPLY;

/** The amount in "raise the budget to $N" (any capitals, `$` optional, decimals allowed), else null. */
export function parseBudgetRaise(text: string): number | null {
	const m = /^\s*raise\s+the\s+budget\s+to\s+\$?\s*(\d+(?:\.\d+)?|\.\d+)\s*[.!]?\s*$/i.exec(text);
	const n = m ? Number(m[1]) : Number.NaN;
	return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * True when a run would go over `budget`: the cost so far plus the estimate is over it, or nothing
 * is left of it. No budget is never over.
 */
export const overBudget = (spent: number, estimate: number, budget: number | null): boolean =>
	budget !== null && (spent + estimate > budget || spent >= budget);

/** The budget to offer: the next whole dollar above the cost so far plus twice the estimate. */
export const raiseTo = (spent: number, estimate: number): number => Math.floor(spent + 2 * estimate) + 1;

/** What's left of `budget` for one run, in whole cents (at least one), or null with no budget. */
export const budgetLeft = (spent: number, budget: number | null): number | null =>
	budget === null ? null : Math.max(0.01, Math.floor((budget - spent) * 100 + 1e-9) / 100);

/** The limit for one run: the smaller of what's left of the task's budget and the stage's own, or null with neither. */
export const runLimit = (left: number | null, stage: number | undefined): number | null => (left === null ? (stage ?? null) : Math.min(left, stage ?? left));

const usd = (n: number): string => `$${n.toFixed(2)}`;

/** The options offered with a budget stop. */
export function budgetOptions(check: Pick<BudgetCheck, "spent" | "estimate">): { label: string; reply: string }[] {
	const n = raiseTo(check.spent, check.estimate);
	return [
		{ label: `Raise the budget to $${n}`, reply: `raise the budget to $${n}` },
		{ label: "Stop", reply: STOP_REPLY },
	];
}

/** The requester's message when the budget stops a stage before it runs. `refused` is a raise that wasn't above the spend. */
export function budgetMessage(stage: string, check: BudgetCheck, refused: number | null = null): string {
	const n = raiseTo(check.spent, check.estimate);
	const why = refused === null ? "" : `$${refused} isn't above the ${usd(check.spent)} spent, so the budget is unchanged.\n\n`;
	const estimate = check.estimate > 0 ? `its highest cost so far in this task, ${usd(check.estimate)}` : "$0, as it hasn't run in this task yet";
	return `${why}\`${stage}\` didn't start, because it could go over this task's budget. Spent so far: ${usd(check.spent)} of ${usd(check.budget ?? 0)}. The estimate for \`${stage}\` is ${estimate}.\n\nReply "raise the budget to $${n}" (or any amount above ${usd(check.spent)}) to go on, or "${STOP_REPLY}" to stop the task.`;
}
