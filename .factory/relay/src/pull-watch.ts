// The pull request watch (specs/review-measures.md, behaviors 18 and 20): on the cron, it asks GitHub
// how the pull requests Feanor reviewed ended, and looks for reverts of the merged ones on the default
// branch. Each repository is checked at most once an hour, with its own installation token.
//
// Every pass is capped: at most 40 requests to GitHub, so that a Worker on Cloudflare's free plan (50
// per invocation, shared with the watchdog) has some left. What doesn't fit goes first next time.
//
// GitHub's API: https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request and
// https://docs.github.com/en/rest/commits/commits#list-commits
import { parse } from "../../runner/schemas/parse.ts";
import { installationToken } from "./config.ts";
import { endPull, REVERT_WINDOW_MS, reposToCheck, revertiblePulls, saveCommitsRead, startCheck } from "./data/pull-requests.ts";
import { StatusError } from "./errors.ts";
import { errorData, log } from "./log.ts";
import type { MergedPullRow } from "./schemas/d1.ts";
import { Commits, PullEnd } from "./schemas/github.ts";
import type { Access } from "./types/access.ts";
import type { Env } from "./types/env.ts";
import type { BranchCommit, PullState, PullWatchDeps, PullWatchResult, Revert } from "./types/pull-watch.ts";

const HOUR = 3_600_000;
/** The most open pull requests read in one check of a repository. */
export const MAX_PULLS = 20;
/** The most pages of 100 commits read in one check. */
export const MAX_PAGES = 5;
const MAX_REQUESTS = 40;
/** The most one repository takes: its token, its pull requests, its commits, and the first page once more. */
const REPO_REQUESTS = 1 + MAX_PULLS + MAX_PAGES + 1;
/**
 * How far before the last read commits are read again: GitHub lists by commit date, and a revert
 * committed on a branch keeps that date when a merge commit brings it in days later.
 */
const OVERLAP_MS = 7 * 24 * HOUR;
const TIMEOUT_MS = 10_000;

type Get = (path: string) => Promise<Response>;

/** A time GitHub sent, as epoch ms. */
function timeOf(iso: string): number {
	const at = Date.parse(iso);
	if (Number.isNaN(at)) throw new Error("GitHub sent a time that isn't one");
	return at;
}

/** GitHub's answer when it won't serve this token at all, so asking for more is no use. */
const refusesAll = (e: unknown): boolean => e instanceof StatusError && [401, 403, 429].includes(e.status);

/** The merged pull requests that `commits` revert, each once, by its earliest revert. `repo` is lowercase. */
export function findReverts(repo: string, merged: readonly MergedPullRow[], commits: readonly BranchCommit[]): Revert[] {
	const found = new Map<number, Revert>();
	for (const { sha, message, at } of commits) {
		// Git shortens the hash when `revert.reference` is set.
		const hashes = [...message.matchAll(/\bThis reverts commit ([0-9a-f]{7,64})\b/gi)].map((m) => (m[1] ?? "").toLowerCase());
		const numbers = [...message.matchAll(/\bReverts ([\w.-]+\/[\w.-]+)#(\d+)\b/gi)].filter((m) => m[1]?.toLowerCase() === repo).map((m) => Number(m[2]));
		if (!hashes.length && !numbers.length) continue;
		for (const { pr, merge_sha, merged_at } of merged) {
			if (!numbers.includes(pr) && !hashes.some((h) => merge_sha?.toLowerCase().startsWith(h))) continue;
			if (at > merged_at + REVERT_WINDOW_MS) continue;
			const before = found.get(pr);
			if (!before || at < before.at) found.set(pr, { pr, sha, at });
		}
	}
	return [...found.values()];
}

/** The last page a list has, from its `Link` header; 1 when it has only this one. */
const lastPage = (r: Response): number => Number(/[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(r.headers.get("link") ?? "")?.[1] ?? 1);

/**
 * The default branch's commits after `from`, at most `MAX_PAGES` pages, and the time they were read
 * up to. GitHub lists the newest first, so when there are more, the last pages are read, the oldest
 * commits: the next check goes on from there.
 */
export async function readCommits(get: Get, repo: string, from: number, now: number): Promise<{ commits: BranchCommit[]; to: number }> {
	const iso = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");
	const read = async (since: number, page: number, head?: string): Promise<{ commits: BranchCommit[]; last: number }> => {
		const query = new URLSearchParams({ since: iso(since), until: iso(now), per_page: "100", page: String(page), ...(head ? { sha: head } : {}) });
		const r = await get(`repos/${repo}/commits?${query}`);
		const list = parse(Commits, await r.json(), "GitHub commits");
		return { commits: list.map((c) => ({ sha: c.sha, message: c.commit.message, at: c.commit.committer?.date ? timeOf(c.commit.committer.date) : now })), last: lastPage(r) };
	};
	let since = from - OVERLAP_MS;
	let newest = await read(since, 1);
	if (newest.last > MAX_PAGES) {
		// Too many to read the overlap again: only the new ones, or it would never catch up.
		since = from;
		newest = await read(since, 1);
	}
	// Later pages are of the same head, so a push meanwhile doesn't move commits between pages.
	const head = newest.commits[0]?.sha;
	const complete = newest.last <= MAX_PAGES;
	const commits = complete ? [...newest.commits] : [];
	let top: BranchCommit | undefined;
	for (let page = newest.last; page > (complete ? 1 : newest.last - MAX_PAGES + 1); page--) {
		const part = await read(since, page, head);
		commits.push(...part.commits);
		top = part.commits[0] ?? top;
	}
	// At least a second on, GitHub's precision, so a check always gets further.
	return { commits, to: complete ? now : Math.min(now, Math.max(top?.at ?? 0, from + 1000)) };
}

async function readPull(get: Get, repo: string, pr: number): Promise<PullState | null> {
	const p = parse(PullEnd, await (await get(`repos/${repo}/pulls/${pr}`)).json(), "GitHub pull request");
	if (p.merged_at) return { state: "merged", merged_at: timeOf(p.merged_at), merge_sha: p.merge_commit_sha };
	return p.state === "closed" ? { state: "closed", merged_at: null, merge_sha: null } : null;
}

/**
 * One pass over the repositories that are due, the oldest check first. Never throws: a repository, or
 * one of its pull requests, that fails is logged and tried again in an hour, and the rest go on.
 */
export async function watchPulls(env: Env, access: Access, ctx: ExecutionContext | undefined, deps: PullWatchDeps): Promise<PullWatchResult> {
	const { now, token = installationToken } = deps;
	const result: PullWatchResult = { repos: 0, merged: 0, closed: 0, reverted: 0 };
	const failed = (what: string, e: unknown, repo: string | null = null) =>
		log(env, ctx, { repo, level: "warn", source: "relay", kind: "error", outcome: "failed", message: `The pull request watch couldn't ${what}`, data: errorData("pull watch", e) }, now);

	let left = MAX_REQUESTS;

	async function check(repo: string): Promise<void> {
		const open = await startCheck(access, env.DB, repo, MAX_PULLS, now);
		left--;
		const bearer = await token(env, access, repo);
		const get: Get = async (path) => {
			left--;
			const r = await fetch(`https://api.github.com/${path}`, {
				headers: { Authorization: `Bearer ${bearer}`, Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" },
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			if (!r.ok) throw new StatusError(r.status, `GET ${path.split("?")[0]}: ${r.status}`);
			return r;
		};
		const errors: { pr: number; e: unknown }[] = [];
		for (const pr of open)
			try {
				const end = await readPull(get, repo, pr);
				if (!end) continue;
				await endPull(access, env.DB, repo, pr, end);
				result[end.state]++;
			} catch (e) {
				if (refusesAll(e)) throw e;
				errors.push({ pr, e });
			}
		// One row for all of them: a check can have twenty.
		if (errors[0]) failed(`read ${errors.length === 1 ? `pull request #${errors[0].pr}` : `${errors.length} pull requests, #${errors[0].pr} first`}`, errors[0].e, repo);

		const merged = await revertiblePulls(access, env.DB, repo);
		if (!merged.length) return;
		const { commits, to } = await readCommits(get, repo, Math.min(...merged.map((m) => m.read_to)), now);
		const reverts = findReverts(repo, merged, commits);
		await saveCommitsRead(access, env.DB, repo, merged.map((m) => m.pr), reverts, to);
		result.reverted += reverts.length;
	}

	let repos: string[] = [];
	try {
		repos = await reposToCheck(access, env.DB, now - HOUR, MAX_REQUESTS);
	} catch (e) {
		failed("list the repositories to check", e);
	}
	for (const repo of repos) {
		if (left < REPO_REQUESTS) break;
		result.repos++;
		try {
			await check(repo);
		} catch (e) {
			failed("check a repository", e, repo);
		}
	}
	return result;
}
