// The fixtures server's seeded data and the GitHub calls its fake answers.
import type { FindingRef, Outcome } from "../../../.factory/runner/schemas/feedback.ts";
import type { Severity, Verdict } from "../../../.factory/runner/schemas/review.ts";
import type { TaskOrigin, TaskState } from "../../../.factory/runner/schemas/state.ts";

/** A tracking issue: `min` is how many minutes ago it was updated. */
export interface FixtureIssue {
	number: number;
	title: string;
	min: number;
	/** None until its first run saves one. */
	state: TaskState | null;
	/** For an issue New task created. */
	body?: string;
	createdAt?: string;
}

/** A workflow run: started `min` minutes ago, ran for `secs` seconds. */
export interface FixtureRun {
	id: number;
	name: string;
	status: string;
	conclusion?: string;
	min: number;
	secs?: number;
}

/** One repository's seeded tasks and runs. */
export interface FixtureRepo {
	issues: FixtureIssue[];
	runs: FixtureRun[];
}

/** A pull request in the panel. */
export interface FixturePull {
	title: string;
	draft: boolean;
	state: string;
	merged?: boolean;
	changed_files: number;
	additions: number;
	deletions: number;
	sha: string;
}

/** A `repository_dispatch` the console sends (api.ts builds it): a `factory-event`, or a `github-review`. */
export interface Dispatch {
	event_type: string;
	client_payload: {
		/** None on a stop, whose task is in `origin`. */
		issue?: number;
		kind?: string;
		origin?: TaskOrigin & { issue: number | null };
		item?: { url: string; title: string; description: string } | null;
		author?: string;
		text?: string;
		review?: number;
		pr?: number;
		reviewer?: string;
	};
}

/** The JSON bodies api.ts sends to GitHub: a dispatch, or a GraphQL query. */
export type GitHubBody = Partial<Dispatch> & {
	/** A new issue's. */
	title?: string;
	body?: string;
	query?: string;
	variables?: { owner: string; name: string; n?: number };
};

/** A pull request a fixture repository has open, from a `feanor/setup-*` branch. */
export interface FixtureSetupPull {
	number: number;
	branch: string;
	title: string;
	/** The files it adds, by path. */
	files: Record<string, string>;
	mergeable_state: string;
}

/** A repository in the Add a project fixtures: what its default branch has and what the App may do. */
export interface FixtureProject {
	repo: string;
	installation: number;
	/** Whether the signed-in user has admin on it. */
	admin: boolean;
	/** Files on the default branch, by path. */
	files: Record<string, string>;
	pr: FixtureSetupPull | null;
	/** Branch rules: the names of required checks. */
	requiredChecks: string[];
	secrets: Set<string>;
}

/** A GitHub App installation in the fixtures. */
export interface FixtureInstallation {
	id: number;
	account: { login: string; type: "User" | "Organization" };
	permissions: Record<string, string>;
	events: string[];
}

/** The bodies the Add a project fake reads: a new git tree, a pull request, a sealed secret. */
export interface ProjectBody {
	tree?: { path: string; content: string }[];
	head?: string;
	title?: string;
	encrypted_value?: string;
	key_id?: string;
}

/** A task the seeded activity tells the story of: `ref` is its Linear identifier, or null for a GitHub task. */
export interface SeedTask {
	repo: string;
	issue: number;
	ref: string | null;
	org: string;
	/** Its run is still going: its story ends mid-stage. */
	running: boolean;
}

/** A tool call in a seeded transcript. */
export interface FixtureCall {
	id: string;
	name: string;
	input: Record<string, unknown>;
}

/** One API request in a seeded transcript, and what the model said. */
export interface FixtureTurn {
	secs: number;
	cost: number;
	/** The subagent's call it is in; none for the stage's own turns. */
	in?: string;
	model?: string;
	thinking?: string;
	text?: string;
	calls?: FixtureCall[];
	/** Its telemetry was lost, so its cost and output tokens aren't known. */
	unmetered?: boolean;
}

/** What a seeded transcript is written with. */
export interface TraceScript {
	prompt(prompt: string): TraceScript;
	turn(turn: FixtureTurn): TraceScript;
	result(call: string, content: unknown, options?: { secs?: number; error?: boolean; parent?: string | null }): TraceScript;
	wait(secs: number): TraceScript;
	end(result: string, cost: number): TraceScript;
}

/** A seeded trace: it started `min` minutes ago and took `ms`. */
export interface FixtureTrace {
	id: string;
	repo: string;
	issue: number;
	runId: number;
	stage: string;
	model: string;
	min: number;
	ms: number;
	cost: number;
	status: "ok" | "failed" | "interrupted";
	/** Its full content isn't stored, as on a relay with no bucket. */
	noTranscript?: boolean;
	write(script: TraceScript, cost: number): TraceScript;
}

/** A seeded finding: a confirmed bug unless it says otherwise. */
export interface SeedFinding {
	title: string;
	detail?: string;
	verdict?: Verdict;
	severity?: Severity;
	lens?: string;
	file?: string;
	line?: number;
	agreed?: boolean;
	/** The finding it checks again. */
	from?: FindingRef;
	/** Set in the console once the reviews are stored. */
	outcome?: Outcome | undefined;
}

/** A merged pull request that is only on the Reviews page. */
export interface SeedPull {
	pr: number;
	/** How many days ago it was merged. */
	days: number;
	preset: string | null;
	/** What its first review found. */
	found: SeedFinding[];
	/** The bugs open after each review, or null for one that failed. */
	rounds: (number | null)[];
	reverted?: boolean;
}
