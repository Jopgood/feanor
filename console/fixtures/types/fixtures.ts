// The fixtures server's seeded data and the GitHub calls its fake answers.
import type { TaskState } from "../../../.factory/runner/schemas/state.ts";

/** A tracking issue: `min` is how many minutes ago it was updated. */
export interface FixtureIssue {
	number: number;
	title: string;
	min: number;
	state: TaskState;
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

/** A `repository_dispatch` the console sends (api.ts builds it). */
export interface Dispatch {
	event_type: string;
	client_payload: {
		issue: number;
		actor?: string;
		text?: string;
		review?: number;
		pr?: number;
		reviewer?: string;
	};
}

/** The JSON bodies api.ts sends to GitHub: a dispatch, or a GraphQL query. */
export type GitHubBody = Partial<Dispatch> & {
	query?: string;
	variables?: { owner: string; name: string; n?: number };
};
