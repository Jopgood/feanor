// The pull request watch (specs/review-measures.md, behaviors 18 and 20).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { runAccess, systemAccess } from "./data/access.ts";
import { endPull, REVERT_WINDOW_MS, reposToCheck, revertiblePulls, saveCommitsRead, startCheck } from "./data/pull-requests.ts";
import { saveReview } from "./data/reviews.ts";
import { findReverts, MAX_PAGES, MAX_PULLS, watchPulls } from "./pull-watch.ts";
import { d1, mockFetch } from "./testing.ts";
import type { TestEnv } from "./testing.ts";

const SYSTEM = systemAccess("test");
const T0 = Date.UTC(2026, 11, 20, 9, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const sha = (c: string) => c.repeat(40);
const iso = (at: number) => new Date(at).toISOString().replace(".000Z", "Z");

type Commit = { sha: string; message: string; at: number };
type Pull = { state: string; merged_at?: number; merge_commit_sha?: string };

/** GitHub, with each repository's pull requests and default branch. A repository or pull request in `broken` fails with 500. */
function setup(t: TestContext) {
	const env: TestEnv = { DB: d1() };
	const pulls = new Map<string, Pull>();
	const branches = new Map<string, Commit[]>();
	const broken = new Set<string>();
	const requests: string[] = [];
	const fetched = mockFetch(t, (url) => {
		const u = new URL(url);
		const [, repo = "", rest = ""] = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(u.pathname) ?? [];
		requests.push(`${repo} ${rest}`);
		if (broken.has(repo) || broken.has(`${repo} ${rest}`)) return new Response("no", { status: 500 });
		if (rest === "commits") {
			const [since, until] = ["since", "until"].map((k) => Date.parse(u.searchParams.get(k) ?? ""));
			const page = Number(u.searchParams.get("page"));
			const all = (branches.get(repo) ?? []).filter((c) => c.at >= (since ?? 0) && c.at <= (until ?? 0)).sort((a, b) => b.at - a.at);
			const last = Math.ceil(all.length / 100);
			return Response.json(all.slice((page - 1) * 100, page * 100).map((c) => ({ sha: c.sha, commit: { message: c.message, committer: { date: iso(c.at) } } })), {
				headers: page < last ? { link: `<https://api.github.com/x?per_page=100&page=${page + 1}>; rel="next", <https://api.github.com/x?per_page=100&page=${last}>; rel="last"` } : {},
			});
		}
		const p = pulls.get(`${repo} ${rest}`) ?? { state: "open" };
		return Response.json({ state: p.state, merged_at: p.merged_at ? iso(p.merged_at) : null, merge_commit_sha: p.merge_commit_sha ?? sha("0") });
	});
	const install = (repo: string) => env.DB.raw.prepare("INSERT INTO installations VALUES (1, ?)").run(repo);
	install("o/r");
	return {
		env, pulls, branches, broken, requests, fetched, install,
		review: (pr: number, repo = "o/r", outcome: "done" | "failed" = "done", issue = 9) =>
			saveReview(SYSTEM, env.DB, repo, { review: { id: randomUUID(), issue, pr, run_url: "u", round: 1, base_sha: sha("a"), head_sha: sha("b"), full_diff: true, outcome }, findings: [] }, T0),
		pass: (now: number, token = async (_e: unknown, _a: unknown, repo: string) => `token ${repo}`) => {
			requests.length = 0;
			return watchPulls(env, SYSTEM, undefined, { now, token });
		},
		row: (pr: number, repo = "o/r") => ({ ...env.DB.raw.prepare("SELECT * FROM pull_requests WHERE repo = ? AND pr = ?").get(repo, pr) }),
		warnings: () => env.DB.raw.prepare("SELECT message FROM activity WHERE level = 'warn' ORDER BY id").all().map((r) => String(r.message)),
	};
}

test("a review adds its pull request once, failed or not; a repeated review adds none", async (t) => {
	const w = setup(t);
	await w.review(1, "O/R", "failed");
	await w.review(1, "o/r", "done", 10);
	const fresh = { repo: "o/r", pr: 1, issue: 9, state: "open", merged_at: null, merge_sha: null, reverted_at: null, reverted_by: null, checked_at: null, commits_read_to: null };
	assert.deepEqual(w.row(1), fresh);
	// A review of one that was closed means it is open again; a merged one stays merged.
	w.env.DB.raw.exec("UPDATE pull_requests SET state = 'closed'");
	await w.review(1);
	assert.equal(w.row(1).state, "open");
	w.env.DB.raw.exec("UPDATE pull_requests SET state = 'merged'");
	await w.review(1);
	assert.equal(w.row(1).state, "merged");
});

test("the migration adds the pull requests reviewed before it, and keeps their reviews", () => {
	const DB = d1(["0008_reviews.sql"]);
	const add = (id: string, repo: string, issue: number, pr: number, at: number) => DB.raw.prepare("INSERT INTO reviews VALUES (?, ?, ?, ?, 'u', 1, 'a', 'b', 1, 'failed', ?)").run(id, repo, issue, pr, at);
	add("2", "o/r", 8, 1, 2);
	add("1", "o/r", 7, 1, 1);
	add("3", "o/x", 9, 1, 3);
	DB.raw.exec(readFileSync(new URL("../migrations/0012_review_outcomes.sql", import.meta.url), "utf8"));
	assert.deepEqual(DB.raw.prepare("SELECT repo, pr, issue, state FROM pull_requests ORDER BY repo").all().map((r) => ({ ...r })), [
		{ repo: "o/r", pr: 1, issue: 7, state: "open" },
		{ repo: "o/x", pr: 1, issue: 9, state: "open" },
	]);
	assert.deepEqual({ ...DB.raw.prepare("SELECT count(*) AS n, count(preset) + count(trace_id) + count(settings) AS filled FROM reviews").get() }, { n: 3, filled: 0 });
});

test("findReverts knows GitHub's message and git revert's, and not an ordinary fix", () => {
	const merged = [
		{ pr: 12, merged_at: T0, merge_sha: "ab".repeat(20), read_to: T0 },
		{ pr: 123, merged_at: T0, merge_sha: "cd".repeat(20), read_to: T0 },
	];
	const found = (message: string, at = T0 + DAY) => findReverts("o/r", merged, [{ sha: sha("f"), message, at }]).map((r) => r.pr);
	// GitHub's revert pull request, squashed with its description.
	assert.deepEqual(found('Revert "Add a cache (#12)" (#30)\n\nReverts O/R#12'), [12]);
	// git revert, and of a merge commit, and with revert.reference.
	assert.deepEqual(found(`Revert "Add a cache (#12)"\n\nThis reverts commit ${"ab".repeat(20)}.`), [12]);
	assert.deepEqual(found(`Revert "Merge pull request #12 from o/x"\n\nThis reverts commit ${"ab".repeat(20)}, reversing\nchanges made to ${"cd".repeat(20)}.`), [12]);
	assert.deepEqual(found("Revert\n\nThis reverts commit abababab (Add a cache (#12), 2026-12-20)."), [12]);
	assert.deepEqual(found(`Two\n\nReverts o/r#123\nThis reverts commit ${"ab".repeat(20)}.`), [12, 123]);
	for (const no of [
		"Fix the cache from #12 (#31)\n\nFollow-up to o/r#12.", `Fix a bug that ${"ab".repeat(20)} added`, "Reverts o/r#1", "Reverts o/r#1234", "Reverts o/other#12", "Reverts x-o/r#12", "Reverts #12",
		`This reverts commit ${"ef".repeat(20)}.`, 'Revert "Add a cache (#12)"',
	]) assert.deepEqual(found(no), [], no);
	assert.deepEqual(found("Reverts o/r#12", T0 + REVERT_WINDOW_MS), [12]);
	assert.deepEqual(found("Reverts o/r#12", T0 + REVERT_WINDOW_MS + 1), [], "after 90 days");
	// Twice: the first one.
	const twice = [T0 + 2 * DAY, T0 + DAY].map((at) => ({ sha: String(at), message: "Reverts o/r#12", at }));
	assert.deepEqual(findReverts("o/r", merged, twice), [{ pr: 12, sha: String(T0 + DAY), at: T0 + DAY }]);
});

test("a pass records merges, closes and reverts, with the repository's own token", async (t) => {
	const w = setup(t);
	for (const pr of [1, 2, 3, 4]) await w.review(pr);
	w.pulls.set("o/r pulls/1", { state: "closed", merged_at: T0 + MIN, merge_commit_sha: sha("1") });
	w.pulls.set("o/r pulls/2", { state: "closed" });
	w.pulls.set("o/r pulls/4", { state: "closed", merged_at: T0 + 2 * MIN, merge_commit_sha: sha("4") });
	w.branches.set("o/r", [
		{ sha: sha("7"), message: "Fix what #4 broke", at: T0 + 9 * MIN },
		{ sha: sha("8"), message: `Revert "One"\n\nThis reverts commit ${sha("1")}.`, at: T0 + 10 * MIN },
	]);
	const now = T0 + HOUR;
	assert.deepEqual(await w.pass(now), { repos: 1, merged: 2, closed: 1, reverted: 1 });
	assert.deepEqual(w.row(1), { repo: "o/r", pr: 1, issue: 9, state: "merged", merged_at: T0 + MIN, merge_sha: sha("1"), reverted_at: T0 + 10 * MIN, reverted_by: sha("8"), checked_at: now, commits_read_to: now });
	assert.deepEqual([w.row(2).state, w.row(2).merged_at, w.row(2).merge_sha], ["closed", null, null]);
	assert.deepEqual([w.row(3).state, w.row(3).merge_sha], ["open", null], "GitHub's test merge isn't one");
	assert.deepEqual([w.row(4).state, w.row(4).reverted_at], ["merged", null]);
	const init = w.fetched.mock.calls[0]?.arguments[1];
	assert.equal(new Headers(init?.headers).get("authorization"), "Bearer token o/r");

	// At most hourly.
	assert.equal((await w.pass(now + 55 * MIN)).repos, 0);
	assert.equal((await w.pass(now + 60 * MIN)).repos, 1);
	assert.deepEqual(w.requests, ["o/r pulls/3", "o/r commits"], "only what can still change");
	// A pull request reviewed meanwhile doesn't bring the check forward.
	await w.review(5);
	assert.equal((await w.pass(now + 70 * MIN)).repos, 0);
	assert.deepEqual(w.warnings(), []);
});

test("a revert is found days after its commit, and until 90 days after the merge", async (t) => {
	const w = setup(t);
	await w.review(1);
	w.pulls.set("o/r pulls/1", { state: "closed", merged_at: T0, merge_commit_sha: sha("1") });
	await w.pass(T0 + DAY);
	await w.pass(T0 + 5 * DAY);
	assert.equal(w.row(1).commits_read_to, T0 + 5 * DAY);
	// Committed on a branch two days before the last read, and only now merged with a merge commit.
	w.branches.set("o/r", [{ sha: sha("8"), message: "Reverts o/r#1", at: T0 + 3 * DAY }]);
	assert.equal((await w.pass(T0 + 6 * DAY)).reverted, 1);
	assert.equal((await w.pass(T0 + 7 * DAY)).repos, 0, "nothing left to check");

	await w.review(2);
	w.pulls.set("o/r pulls/2", { state: "closed", merged_at: T0, merge_commit_sha: sha("2") });
	assert.equal((await w.pass(T0 + 89 * DAY)).repos, 1);
	assert.equal((await w.pass(T0 + 91 * DAY)).repos, 1, "the last days are still read");
	assert.equal((await w.pass(T0 + 92 * DAY)).repos, 0);
});

test("a long list of commits is read oldest first, over several checks, with none skipped", async (t) => {
	const w = setup(t);
	await w.review(1);
	await w.review(2);
	w.pulls.set("o/r pulls/1", { state: "closed", merged_at: T0, merge_commit_sha: sha("1") });
	w.pulls.set("o/r pulls/2", { state: "closed", merged_at: T0, merge_commit_sha: sha("2") });
	const many = Array.from({ length: 1000 }, (_, i) => ({ sha: `c${i}`, message: "Work", at: T0 + (i + 1) * MIN }));
	many[450] = { sha: "r2", message: "Reverts o/r#2", at: T0 + 451 * MIN };
	many[990] = { sha: "r1", message: "Reverts o/r#1", at: T0 + 991 * MIN };
	w.branches.set("o/r", many);
	let now = T0 + 2 * DAY;
	assert.equal((await w.pass(now)).reverted, 0);
	assert.ok(w.requests.filter((r) => r.endsWith("commits")).length <= MAX_PAGES + 1);
	const read = Number(w.row(1).commits_read_to);
	assert.ok(read > T0 && read < now, "not past what wasn't read");
	const found: unknown[] = [];
	for (let i = 0; i < 4; i++) {
		await w.pass((now += HOUR));
		found.push([w.row(2).reverted_by, w.row(1).reverted_by]);
	}
	assert.deepEqual(found.at(-1), ["r2", "r1"]);
});

test("each check is capped, the oldest first, and one failing pull request doesn't hold up the rest", async (t) => {
	const w = setup(t);
	for (let pr = 1; pr <= MAX_PULLS + 5; pr++) await w.review(pr);
	w.broken.add("o/r pulls/1");
	w.pulls.set("o/r pulls/2", { state: "closed" });
	assert.equal((await w.pass(T0)).closed, 1);
	assert.equal(w.requests.length, MAX_PULLS);
	assert.deepEqual(w.warnings(), ["The pull request watch couldn't read pull request #1"]);
	await w.pass(T0 + HOUR);
	assert.deepEqual(w.requests.slice(0, 6), [21, 22, 23, 24, 25, 1].map((n) => `o/r pulls/${n}`));
});

test("one repository failing doesn't stop the others, and waits its hour", async (t) => {
	const w = setup(t);
	for (const repo of ["o/a", "o/b", "o/z"]) {
		w.install(repo);
		await w.review(1, repo);
		w.pulls.set(`${repo} pulls/1`, { state: "closed", merged_at: T0, merge_commit_sha: sha("1") });
	}
	await w.review(1, "o/gone"); // without the App
	w.broken.add("o/b commits");
	const token = async (_e: unknown, _a: unknown, repo: string) => {
		if (repo === "o/a") throw new Error("the GitHub App is suspended");
		return "t";
	};
	assert.deepEqual(await w.pass(T0 + HOUR, token), { repos: 3, merged: 2, closed: 0, reverted: 0 });
	assert.equal(w.row(1, "o/z").commits_read_to, T0 + HOUR);
	assert.equal(w.row(1, "o/b").commits_read_to, null, "read again from the merge");
	assert.equal(w.warnings().length, 2);
	assert.equal(w.row(1, "o/gone").checked_at, null);
	assert.equal((await w.pass(T0 + HOUR + 5 * MIN, token)).repos, 0);
	assert.equal((await w.pass(T0 + 2 * HOUR, token)).repos, 3);
});

test("a pass stays under 50 requests, and the rest go first in the next", async (t) => {
	const w = setup(t);
	const repos = Array.from({ length: 30 }, (_, i) => `o/n${String(i).padStart(2, "0")}`);
	for (const repo of repos) {
		w.install(repo);
		for (let pr = 1; pr <= 3; pr++) await w.review(pr, repo);
	}
	const seen = new Set<string>();
	for (let i = 0; i < 12; i++) {
		const { repos: n } = await w.pass(T0 + i * 5 * MIN);
		assert.ok(w.requests.length + n <= 40, `${w.requests.length} requests and ${n} tokens`);
		for (const r of w.requests) seen.add(r.split(" ")[0] ?? "");
	}
	assert.equal(seen.size, repos.length, "all within the hour");
});

test("a database that fails is logged, not thrown", async (t) => {
	const w = setup(t);
	w.env.DB.raw.exec("DROP TABLE pull_requests");
	assert.equal((await w.pass(T0)).repos, 0);
	assert.deepEqual(w.warnings(), ["The pull request watch couldn't list the repositories to check"]);
});

test("another repository's pull requests can't be read or written", async (t) => {
	const w = setup(t);
	w.install("o/secret");
	await w.review(1, "o/secret");
	const end = { state: "merged", merged_at: T0, merge_sha: sha("1") } as const;
	const user = { kind: "user" as const, login: "james", repos: ["o/r"], accounts: [] };
	for (const access of [runAccess({ repo: "o/r", runId: "77" }), user]) {
		const { DB } = w.env;
		assert.deepEqual(await reposToCheck(access, DB, T0, 10), []);
		await assert.rejects(startCheck(access, DB, "o/secret", 10, T0), { status: 404 });
		await assert.rejects(endPull(access, DB, "o/secret", 1, end), { status: 404 });
		await assert.rejects(saveCommitsRead(access, DB, "o/secret", [1], [], T0), { status: 404 });
		await endPull(SYSTEM, DB, "o/secret", 1, end);
		assert.deepEqual(await revertiblePulls(access, DB, "o/secret"), []);
		w.env.DB.raw.exec("UPDATE pull_requests SET state = 'open', merged_at = NULL, merge_sha = NULL");
	}
	assert.deepEqual([w.row(1, "o/secret").state, w.row(1, "o/secret").checked_at], ["open", null]);
});
