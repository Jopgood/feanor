// The runner's gates (gates.ts) and the merge check after each run (merge-check.ts).
import type { MergedPull } from "../schemas/github.ts";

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
	gate: "approval" | "merge" | null;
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
