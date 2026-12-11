// The check after each run that backs up the merge hook (specs/blueprint-harness.md, behavior 12):
// the default branch's head before and after the run, and the pull requests merged while it ran.
// `ghFn` runs `gh`, so tests pass a fake.
import { detectMerge } from "./gates.ts";
import { Branch, ClosedPulls, MergedPull, Repository, Viewer } from "./schemas/github.ts";
import { parse } from "./schemas/parse.ts";
import type { GhFn } from "./types/io.ts";
import type { MergeBaseline, MergeFound } from "./types/gates.ts";

const json = (ghFn: GhFn, args: string[]): unknown => JSON.parse(ghFn(args) || "null");

/** The account `GH_TOKEN` acts as: the App's bot (`<slug>[bot]`) for an installation token. Null when it can't be read. */
export function botLogin(ghFn: GhFn): string | null {
	try {
		return parse(Viewer, json(ghFn, ["api", "graphql", "-f", "query={viewer{login}}"]), "GitHub viewer").data.viewer.login;
	} catch {
		return null;
	}
}

export function defaultBranchName(ghFn: GhFn, repo: string): string {
	return parse(Repository, json(ghFn, ["api", `repos/${repo}`]), `GitHub repository ${repo}`).default_branch;
}

export function branchHead(ghFn: GhFn, repo: string, branch: string): string {
	return parse(Branch, json(ghFn, ["api", `repos/${repo}/branches/${encodeURIComponent(branch)}`]), `GitHub branch ${branch}`).commit.sha;
}

/**
 * Pull requests merged at or after `since`, with who merged them. The list has no `merged_by`, so
 * each one merged in the window is read on its own; merging updates a pull request, so the most
 * recently updated page holds them.
 */
export function mergedSince(ghFn: GhFn, repo: string, since: string): MergedPull[] {
	const from = Math.floor(Date.parse(since) / 1000) * 1000;
	const page = parse(
		ClosedPulls,
		json(ghFn, ["api", `repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=50`]),
		`GitHub closed pull requests of ${repo}`,
	);
	return page
		.filter((p) => p.merged_at && Date.parse(p.merged_at) >= from)
		.map((p) => parse(MergedPull, json(ghFn, ["api", `repos/${repo}/pulls/${p.number}`]), `GitHub pull request ${repo}#${p.number}`));
}

/** Records the default branch's head before a run. */
export function mergeBaseline(ghFn: GhFn, repo: string, branch: string, now: Date = new Date()): MergeBaseline {
	return { branch, head: branchHead(ghFn, repo, branch), bot: botLogin(ghFn), since: now.toISOString() };
}

/** After a run: what changed on the default branch that the factory did, or null. */
export function checkMerge(ghFn: GhFn, repo: string, base: MergeBaseline): MergeFound | null {
	return detectMerge(base.head, branchHead(ghFn, repo, base.branch), mergedSince(ghFn, repo, base.since), base.bot);
}
