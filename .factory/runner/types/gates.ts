// The runner's gates (gates.ts), the merge check after each run (merge-check.ts), the rule check
// after a stage that outputs `pr` (rules.ts) and the budget check before each run (budget.ts).
import type { MergedPull } from "../schemas/github.ts";

/** A gate that decided a step: `rule:<name>` for a repository rule. */
export type GateName = "approval" | "merge" | "budget" | `rule:${string}`;

/** A repository rule a pull request broke, and the changed files that triggered it. */
export interface RuleFailure {
	rule: string;
	files: string[];
	/** The rule's `require` globs; empty when it forbids the change outright. */
	require: string[];
}

/** The budget check before a run. */
export interface BudgetCheck {
	/** The task's cost so far, in US dollars. */
	spent: number;
	/** The highest earlier cost of the stage in this task, or 0. */
	estimate: number;
	/** The task's budget, with any raise applied; null when off. */
	budget: number | null;
}

/** The task's step records and budget raise, as the relay holds them (`GET /runner/steps`). */
export interface TaskSpend {
	spent: number;
	estimate: number;
	/** The requester's raise for this issue, or null. */
	raised: number | null;
}

/** What the merge check found: the default branch's new head, and the pull requests the bot merged. */
export interface MergeFound {
	/** The default branch's head after the run, when it moved and no one else's merge explains it. */
	commit: string | null;
	pulls: MergedPull[];
}

/** The default branch and its head, recorded before a run. */
export interface MergeBaseline {
	branch: string;
	head: string;
	/** The account `GH_TOKEN` acts as, or null when it couldn't be read. */
	bot: string | null;
	/** ISO 8601, when the baseline was taken. */
	since: string;
}

/** Where a finished run goes: the route or `wait`, and the gate that decided it, if any. */
export interface StepDecision {
	next: string;
	gate: GateName | null;
	/** True when the task stops (a merge was found). */
	stop: boolean;
	message: string;
	/** Choices to offer with a wait; null keeps the worker's own. */
	options: { label: string; reply: string }[] | null;
}

/** How `blockReason` learns about the repository; `currentBranch` runs only when needed. */
export interface PushContext {
	defaultBranch: string;
	currentBranch: () => string | null;
}

/** A pull request a stage's `pr` output names. */
export interface PullRef {
	repo: string;
	number: number;
	url: string;
}

/** A pull request that broke the repository's rules, and what it broke. */
export interface RuleCheck {
	pr: string;
	failures: RuleFailure[];
}
