// The pull request watch (src/pull-watch.ts).
import type { Access } from "./access.ts";
import type { Env } from "./env.ts";

export interface PullWatchDeps {
	/** The cron's scheduled time, in epoch ms. */
	now: number;
	/** A repository's installation token; default: the GitHub App's. */
	token?: (env: Env, access: Access, repo: string) => Promise<string>;
}

/** What one pass did, for tests. */
export interface PullWatchResult {
	/** Repositories checked, failed ones included. */
	repos: number;
	merged: number;
	closed: number;
	reverted: number;
}

/** How a pull request ended. Times are epoch ms. */
export type PullState = { state: "merged"; merged_at: number; merge_sha: string | null } | { state: "closed"; merged_at: null; merge_sha: null };

/** A commit on the default branch; `at` is when it was committed, epoch ms. */
export interface BranchCommit {
	sha: string;
	message: string;
	at: number;
}

/** A pull request that was reverted, by which commit and when. */
export interface Revert {
	pr: number;
	sha: string;
	at: number;
}
