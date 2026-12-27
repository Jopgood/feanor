// The review stage (review.ts, review-prompt.ts and review-run.ts; specs/review-stage.md).
import type { Git } from "../git.ts";
import type { ReviewConfig, RunnableBlueprint } from "../schemas/blueprint.ts";
import type { Finding, StoredReview } from "../schemas/review.ts";
import type { Fix, OpenBug, ReviewOutputs } from "../schemas/review-files.ts";
import type { TaskState } from "../schemas/state.ts";
import type { Settings } from "./definition.ts";
import type { GhFn, RelayOptions } from "./io.ts";
import type { ClaudeRun, CurrentIssue } from "./task.ts";
import type { RunOptions } from "./trace.ts";

/** A review stage as it was when the job started: nothing a stage changes in the checkout changes it. */
export interface ReviewDefinition {
	config: ReviewConfig;
	/** The route taken when the rounds end. */
	next: string;
	settings: Settings;
	/** The worker's system prompt. */
	worker: string;
	/** The stage's prompt. */
	prompt: string;
	lenses: { name: string; text: string }[];
	/** The runner's files the no-merge and no-push hook needs, by path from the runner's folder. */
	hooks: ReadonlyMap<string, string>;
}

/** The paths in a review run's working folder. */
export interface ReviewFolder {
	root: string;
	/** `claude`'s working directory, empty. */
	work: string;
	/** The checked-out head commit. */
	head: string;
	input: string;
	finders: string;
	findings: string;
	votes: string;
}

/** What one review covers. */
export interface ReviewDiff {
	base: string;
	/** Whether it is the whole pull request. */
	full: boolean;
	files: string[];
	text: string;
}

/** What one review is of (review-run.ts `prepareReview`). */
export interface ReviewInput {
	/** The review stage's name. */
	name: string;
	def: ReviewDefinition;
	repo: string;
	/** Git in the repository to check the head commit out from. */
	git: Git;
	pull: { title: string; html_url: string; body?: string | null | undefined };
	head: string;
	diff: ReviewDiff;
	/** `request.json`. */
	request: Record<string, unknown>;
	/** `issue.json`, when the task was asked outside GitHub. */
	issue?: unknown;
	/** The rule files' texts, by name. */
	rules: ReadonlyMap<string, string>;
	/** Confirmed bugs to check again, and what the fixing stage said about them. */
	open?: readonly OpenBug[];
	answers?: FixAnswers;
}

/** A review's working folder, and what `claude` runs with in it. */
export interface PreparedReview {
	folder: ReviewFolder;
	prompt: string;
	options: RunOptions;
	/** Removes the folder. It can be called twice. */
	close: () => void;
}

/** What the stage's agents are told about one review. */
export interface ReviewBrief {
	folder: ReviewFolder;
	repo: string;
	pr: string;
	base: string;
	head: string;
	/** Whether the diff is the whole pull request. */
	full: boolean;
	openBugs: number;
	/** The rule files the default branch has. */
	rules: string[];
}

/** One verifier's votes, by finding ID. */
export interface VoteSet {
	verifier: number;
	votes: ReadonlyMap<string, { real: boolean; verdict?: Finding["verdict"] | null | undefined; severity?: Finding["severity"] | null | undefined; reason: string }>;
}

/** A nit or a pre-existing problem, for the posted review. */
export interface Note {
	verdict: "nit" | "pre_existing";
	file: string;
	line: number | null;
	title: string;
}

/** What the posted review says. */
export interface ReviewReport {
	openBugs: readonly OpenBug[];
	notes: readonly Note[];
	fixed: number;
	/** Reviews that finished. */
	rounds: number;
	/** The last reviewed commit. */
	head: string | null;
	/** Why the pull request isn't fully reviewed. */
	incomplete: string | null;
	/** Findings left out because there were too many. */
	dropped: number;
}

/** A line comment, as GitHub's create-review API takes it. */
export interface LineComment {
	path: string;
	line: number;
	side: "RIGHT";
	body: string;
}

/** What a review stage needs from the task. */
export interface ReviewContext {
	issue: number;
	/** The review stage's name. */
	name: string;
	def: ReviewDefinition;
	blueprint: RunnableBlueprint;
	state: TaskState;
	current: CurrentIssue | undefined;
	repo: string;
	runUrl: string;
	/** The repository's checkout. */
	checkout: string;
	gh: GhFn;
	viaRelay: boolean;
	dry: boolean;
	relay?: RelayOptions;
}

/** Where the review stage goes next, decided without `claude` or after it. */
export interface ReviewStep {
	/** A route, or the review stage itself to try a failed review again. */
	next: string;
	message: string;
	outputs: ReviewOutputs | null;
	failed: boolean;
}

/** A review that is ready to run. */
export interface ReviewJob {
	prompt: string;
	worker: string;
	options: RunOptions;
	/** Reads the results and decides the step. `taskLimit`: the run's limit was what was left of the task's budget, not the stage's own. */
	finish: (run: Pick<ClaudeRun, "failed" | "subtype" | "error" | "cost" | "limit" | "trace">, taskLimit: boolean) => Promise<ReviewStep>;
	/** Removes the working folder. */
	close: () => void;
}

export interface Reviewer {
	/** Gives a step when there is nothing to review, else the review to run. */
	start: () => Promise<{ step: ReviewStep } | { job: ReviewJob }>;
	/** Records the fixes the fixing stage just named a commit for, whether or not a review follows. It never throws. */
	recordFixes: () => Promise<void>;
}

/** What `roundsUsed` counts from. */
export interface RoundInput {
	/** This task's stored reviews. */
	stored: readonly Pick<StoredReview, "outcome">[];
	runs: TaskState["runs"];
	review: string;
	fix: string | false;
}

/** The fixing stage's answers, by bug ID. */
export type FixAnswers = ReadonlyMap<string, Fix>;
