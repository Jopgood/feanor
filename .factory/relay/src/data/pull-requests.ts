// The pull requests Feanor reviewed (specs/review-measures.md, behavior 18): `pull_requests`, whether
// each was merged, closed or reverted. A review adds the row (reviews.ts), and the cron fills in the
// rest (pull-watch.ts). Repositories are stored lowercase.
import { all, first } from "../db.ts";
import { CountRow, MeasuredPull, MergedPullRow, PullNumberRow, PullRow, RepoRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import type { PullState, Revert } from "../types/pull-watch.ts";
import { mustSee, repoWhere } from "./access.ts";

/** How long after its merge a pull request can count as reverted. */
export const REVERT_WINDOW_MS = 90 * 86_400_000;

/** How far the default branch was read for a merged pull request: from its merge on. */
const READ_TO = "max(merged_at, coalesce(commits_read_to, 0))";
/** Merged, and the default branch isn't read to the end of its 90 days yet. */
const REVERTIBLE = `state = 'merged' AND reverted_at IS NULL AND ${READ_TO} < merged_at + ${REVERT_WINDOW_MS}`;

/** Joins `reviews r` to its pull request, when that was merged at or after the first parameter. */
export const MERGED_SINCE = "JOIN pull_requests p ON p.repo = r.repo AND p.pr = r.pr AND p.state = 'merged' AND p.merged_at >= ?";

/**
 * The statement that adds a reviewed pull request, for the batch that stores the review. The first
 * task to review it stays its task. One that was closed is open again if it is being reviewed.
 */
export function addPull(access: Access, db: D1Database, repo: string, pr: number, issue: number): D1PreparedStatement {
	mustSee(access, repo);
	return db
		.prepare("INSERT INTO pull_requests (repo, pr, issue, state) VALUES (?, ?, ?, 'open') ON CONFLICT (repo, pr) DO UPDATE SET state = 'open' WHERE state = 'closed'")
		.bind(repo.toLowerCase(), pr, issue);
}

/**
 * Up to `limit` repositories with the App and something to check, none of it checked since `before`:
 * those never checked first, then by the oldest check.
 */
export async function reposToCheck(access: Access, db: D1Database, before: number, limit: number): Promise<string[]> {
	const scope = repoWhere(access);
	const rows = await all(
		RepoRow,
		db
			.prepare(
				`SELECT repo FROM pull_requests WHERE (state = 'open' OR (${REVERTIBLE})) AND repo IN (SELECT repo FROM installations) AND (${scope.sql})
				GROUP BY repo HAVING coalesce(max(checked_at), 0) <= ? ORDER BY coalesce(max(checked_at), 0), repo LIMIT ?`,
			)
			.bind(...scope.params, before, limit),
		"repositories to check",
	);
	return rows.map((r) => r.repo);
}

/**
 * Starts a check of `repo`: gives up to `limit` of its open pull requests, the oldest check first, and
 * marks them and its merged ones as checked now. That comes before GitHub is asked, so what fails
 * waits its turn like the rest.
 */
export async function startCheck(access: Access, db: D1Database, repo: string, limit: number, now: number): Promise<number[]> {
	mustSee(access, repo);
	const name = repo.toLowerCase();
	const open = await all(PullNumberRow, db.prepare("SELECT pr FROM pull_requests WHERE repo = ? AND state = 'open' ORDER BY coalesce(checked_at, 0), pr LIMIT ?").bind(name, limit), "open pull requests");
	const prs = open.map((r) => r.pr);
	await db.prepare(`UPDATE pull_requests SET checked_at = ? WHERE repo = ? AND (pr IN (SELECT value FROM json_each(?)) OR (${REVERTIBLE}))`).bind(now, name, JSON.stringify(prs)).run();
	return prs;
}

/** Records how an open pull request ended. */
export async function endPull(access: Access, db: D1Database, repo: string, pr: number, end: PullState): Promise<void> {
	mustSee(access, repo);
	await db
		.prepare("UPDATE pull_requests SET state = ?, merged_at = ?, merge_sha = ? WHERE repo = ? AND pr = ? AND state = 'open'")
		.bind(end.state, end.merged_at, end.merge_sha, repo.toLowerCase(), pr)
		.run();
}

/** The merged pull requests that may still be reverted, and how far the default branch was read for each. */
export function revertiblePulls(access: Access, db: D1Database, repo: string): Promise<MergedPullRow[]> {
	const scope = repoWhere(access);
	return all(
		MergedPullRow,
		db.prepare(`SELECT pr, merged_at, merge_sha, ${READ_TO} AS read_to FROM pull_requests WHERE repo = ? AND ${REVERTIBLE} AND (${scope.sql})`).bind(repo.toLowerCase(), ...scope.params),
		"merged pull requests",
	);
}

/** Records the reverts found, and that the default branch was read up to `to` for `prs`, all or nothing. */
export async function saveCommitsRead(access: Access, db: D1Database, repo: string, prs: readonly number[], reverts: readonly Revert[], to: number): Promise<void> {
	mustSee(access, repo);
	const name = repo.toLowerCase();
	await db.batch([
		...reverts.map((r) => db.prepare("UPDATE pull_requests SET reverted_at = ?, reverted_by = ? WHERE repo = ? AND pr = ? AND reverted_at IS NULL").bind(r.at, r.sha, name, r.pr)),
		db.prepare(`UPDATE pull_requests SET commits_read_to = ? WHERE repo = ? AND pr IN (SELECT value FROM json_each(?)) AND ${READ_TO} < ?`).bind(to, name, JSON.stringify(prs), to),
	]);
}

/** `repo`'s reviewed pull requests merged since `since`. */
export function mergedPulls(access: Access, db: D1Database, repo: string, since: number): Promise<MeasuredPull[]> {
	const scope = repoWhere(access);
	return all(
		MeasuredPull,
		db.prepare(`SELECT pr, reverted_at FROM pull_requests WHERE repo = ? AND state = 'merged' AND merged_at >= ? AND (${scope.sql}) ORDER BY pr`).bind(repo.toLowerCase(), since, ...scope.params),
		"merged pull requests",
	);
}

/** How many of `repo`'s pull requests were ever reviewed, merged or not. */
export async function countPulls(access: Access, db: D1Database, repo: string): Promise<number> {
	const scope = repoWhere(access);
	return (await first(CountRow, db.prepare(`SELECT count(*) AS n FROM pull_requests WHERE repo = ? AND (${scope.sql})`).bind(repo.toLowerCase(), ...scope.params), "reviewed pull requests"))?.n ?? 0;
}

/** The pull requests that a task's reviews are of. */
export function taskPulls(access: Access, db: D1Database, repo: string, issue: number): Promise<PullRow[]> {
	const scope = repoWhere(access);
	const name = repo.toLowerCase();
	return all(
		PullRow,
		db
			.prepare(`SELECT pr, state, merged_at, reverted_at FROM pull_requests WHERE repo = ? AND pr IN (SELECT pr FROM reviews WHERE repo = ? AND issue = ?) AND (${scope.sql}) ORDER BY pr`)
			.bind(name, name, issue, ...scope.params),
		"a task's pull requests",
	);
}
