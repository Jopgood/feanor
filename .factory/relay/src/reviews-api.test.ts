// The console's review routes (specs/review-measures.md, behaviors 6, 8, 14–20): the measures, a task's
// findings, setting an outcome, and that none of them reaches another repository's rows.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { beforeEach, test } from "node:test";
import type { FindingRef } from "../../runner/schemas/feedback.ts";
import type { Finding, Review } from "../../runner/schemas/review.ts";
import { clearCache, handleApi } from "./api.ts";
import { consoleCookie } from "./console-session.ts";
import { systemAccess } from "./data/access.ts";
import { mergedOutcomes, pullOutcomes, saveConsoleOutcome, saveOutcomes } from "./data/outcomes.ts";
import { countPulls, endPull, mergedPulls, taskPulls } from "./data/pull-requests.ts";
import { saveFeedback, taskComments } from "./data/review-comments.ts";
import { mergedFindings, mergedReviews, pullReviews, reviewedPull, saveReview } from "./data/reviews.ts";
import { storedTraces } from "./data/traces.ts";
import { clearVisibleCache } from "./data/user-access.ts";
import { d1, fakeAuth, reply } from "./testing.ts";
import type { FakeD1 } from "./testing.ts";
import type { Env } from "./types/env.ts";
import type { FetchFn } from "./types/fetch.ts";
import type { ReviewMeasures, TaskReviews } from "./types/reviews.ts";

const KEY = "k";
const DAY = 86_400_000;
const SYSTEM = systemAccess("test");
const sha = (c: string) => c.repeat(40);

beforeEach(() => {
	clearCache();
	clearVisibleCache();
});

function setup() {
	const DB = d1();
	DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r'), (2, 'o/secret')");
	// Only the bindings these routes read.
	const env = { DB, TOKEN_ENCRYPTION_KEY: KEY } as unknown as Env;
	return { env, DB };
}
/** The signed-in person can push to o/r, and only read o/secret. */
const github: FetchFn = async (url) => reply({ permissions: { pull: true, push: url.endsWith("/repos/o/r") } });
async function call(env: Env, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
	const cookie = (await consoleCookie(env, { login: "james", id: 1, token: "t" })).split(";")[0] ?? "";
	const init = body === undefined ? {} : { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) };
	return handleApi(new Request(`https://c.example/api/repos/${path}`, { ...init, headers: { cookie, ...headers } }), env, github, fakeAuth());
}
async function read<T>(env: Env, path: string): Promise<T> {
	const r = await call(env, path);
	assert.equal(r.status, 200);
	return (await r.json()) as T; // the relay's own answer; the test names its type
}

const finding = (seq: number, over: Partial<Finding> = {}): Finding => ({
	seq, lens: "security", verdict: "bug", severity: "high", file: "src/a.ts", line: 12, title: `Finding ${seq}`, detail: "It throws.", agreed: true, votes_real: 2, votes: [], carried_from: null, ...over,
});
async function review(DB: FakeD1, findings: Finding[], over: Partial<Review> = {}, repo = "o/r", at = Date.now()): Promise<string> {
	const id = randomUUID();
	const r = { id, issue: 9, pr: 20, run_url: "https://github.com/o/r/actions/runs/77", round: 1, base_sha: sha("a"), head_sha: sha("b"), full_diff: true, outcome: "done" as const, preset: "pipeline", ...over };
	assert.ok(await saveReview(SYSTEM, DB, repo, { review: r, findings }, at));
	return id;
}
const merge = (DB: FakeD1, pr: number, at: number, repo = "o/r") => endPull(SYSTEM, DB, repo, pr, { state: "merged", merged_at: at, merge_sha: sha("c") });
const ref = (review_id: string, seq = 1): FindingRef => ({ review_id, seq });
const count = (DB: FakeD1) => Number(DB.raw.prepare("SELECT count(*) AS n FROM finding_outcomes").get()?.n);

test("the measures are of pull requests merged in the period", async () => {
	const { env, DB } = setup();
	const now = Date.now();
	const fixed = await review(DB, [finding(1), finding(2, { verdict: "nit" })]);
	await saveOutcomes(SYSTEM, DB, "o/r", { pr: 20, outcomes: [{ source: "review", finding: ref(fixed), outcome: "fixed" }] }, now);
	await merge(DB, 20, now - 10 * DAY);
	await review(DB, [finding(1)], { pr: 21 });
	await merge(DB, 21, now - 40 * DAY);
	await review(DB, [finding(1)], { pr: 22 });
	await merge(DB, 22, now - 200 * DAY);
	await review(DB, [finding(1)], { pr: 23 }); // still open
	await review(DB, [finding(1)], { pr: 24 });
	await endPull(SYSTEM, DB, "o/r", 24, { state: "closed", merged_at: null, merge_sha: null });

	const bugs = async (query: string) => {
		const m = await read<ReviewMeasures>(env, `o/r/reviews${query}`);
		assert.equal(m.reviewed, 5);
		return [m.days, ...m.presets.map((p) => [p.preset, p.pulls, p.bugs.fixed, p.bugs.open, p.bugs.total, p.nits.total])];
	};
	assert.deepEqual(await bugs("?days=30"), [30, ["pipeline", 1, 1, 0, 1, 1]]);
	assert.deepEqual(await bugs("?days=90"), [90, ["pipeline", 2, 1, 1, 2, 1]]);
	assert.deepEqual(await bugs(""), [null, ["pipeline", 3, 1, 2, 3, 1]]);
	assert.deepEqual(await bugs("?days=1"), [1]);
	for (const q of ["?days=", "?days=0", "?days=x", "?days=1.5"]) assert.equal((await call(env, `o/r/reviews${q}`)).status, 400, q);
});

test("a task lists its confirmed findings once, with who set each outcome, and its comments", async () => {
	const { env, DB } = setup();
	const now = Date.now();
	const [kept, gone, failed] = [randomUUID(), randomUUID(), randomUUID()];
	DB.raw.prepare("INSERT INTO traces (id, repo, issue, run_id, stage, model, status, started_at, duration_ms, spans_dropped, created_at) VALUES (?, 'o/r', 9, '77', 'review', 'opus', 'ok', ?, 1, 0, ?)").run(kept, now, now);
	const one = await review(DB, [finding(1), finding(2, { agreed: false }), finding(3, { verdict: "nit" })], { trace_id: gone, outcome: "fix" }, "o/r", now - 40 * DAY);
	const two = await review(DB, [finding(1, { carried_from: ref(one) }), finding(2)], { round: 2, trace_id: kept }, "o/r", now - DAY);
	await review(DB, [finding(1)], { pr: 21, issue: 10 });
	await saveFeedback(SYSTEM, DB, "o/r", {
		pr: 20, issue: 9,
		comments: [
			{ kind: "line", github_id: 5, author: "ada", path: "src/a.ts", line: 12, body: "Not a bug.", url: "https://github.com/o/r/pull/20#discussion_r5", finding: ref(two), created_at: now - DAY },
			{ kind: "review", github_id: 6, author: "ada", path: null, line: null, body: "Nice.", url: "https://github.com/o/r/pull/20#pullrequestreview-6", finding: null, created_at: now },
		],
		answers: [{ kind: "line", github_id: 5, result: "unchanged", note: "Agreed.", trace_id: failed }],
	});
	await saveOutcomes(SYSTEM, DB, "o/r", { pr: 20, outcomes: [
		{ source: "review", finding: ref(two), outcome: "open", trace_id: kept },
		{ source: "reply", finding: ref(two), outcome: "wrong", comment: { kind: "line", github_id: 5 }, set_by: "ada", trace_id: failed },
	] }, now);

	const got = await read<TaskReviews>(env, "o/r/tasks/9/reviews");
	assert.deepEqual(got.pulls, [{ pr: 20, state: "open", merged_at: null, reverted_at: null }]);
	assert.deepEqual(got.findings.map((f) => [f.review_id, f.seq, f.verdict, f.round, f.trace.status, f.outcome?.outcome ?? null, f.others.map((o) => o.outcome)]), [
		[one, 1, "bug", 1, "expired", "wrong", ["open"]],
		[one, 3, "nit", 1, "expired", null, []],
		[two, 2, "bug", 2, "stored", null, []],
	]);
	assert.deepEqual(got.findings[0]?.outcome, {
		outcome: "wrong", source: "reply", set_by: "ada", note: null, commit_sha: null, created_at: now, trace: { id: failed, status: "missing" }, comment: { kind: "line", github_id: 5 },
	});
	assert.deepEqual(got.comments.map((c) => [c.github_id, c.finding, c.answer]), [
		[5, ref(one), { result: "unchanged", note: "Agreed.", commit_sha: null, trace: { id: failed, status: "missing" } }],
		[6, null, null],
	]);
	// A task that was never reviewed, and one that isn't there, have nothing.
	assert.deepEqual(await read(env, "o/r/tasks/404/reviews"), { pulls: [], findings: [], comments: [] });
	assert.equal((await call(env, "o/r/tasks/x/reviews")).status, 400);
});

test("anyone who can push sets any outcome, and each is kept with their name and note", async () => {
	const { env, DB } = setup();
	const one = await review(DB, [finding(1), finding(2, { agreed: false })], { outcome: "fix" });
	const two = await review(DB, [finding(4, { carried_from: ref(one) })], { round: 2 });
	const set = async (body: unknown, path = `${two}/4`, headers = {}) => (await call(env, `o/r/findings/${path}/outcome`, body, headers)).status;
	for (const outcome of ["fixed", "wrong", "unimportant"]) assert.equal(await set({ outcome }), 200);
	assert.equal(await set({ outcome: "open", note: "  Still there.\n" }), 200);
	const [f] = (await read<TaskReviews>(env, "o/r/tasks/9/reviews")).findings;
	// It belongs to the finding as first reported.
	assert.deepEqual([f?.review_id, f?.others.map((o) => o.outcome)], [one, ["fixed", "wrong", "unimportant"]]);
	const { created_at: _, ...latest } = f?.outcome ?? {};
	assert.deepEqual(latest, { outcome: "open", source: "console", set_by: "james", note: "Still there.", commit_sha: null, trace: { id: null, status: "missing" }, comment: null });
	// The factory's next one doesn't replace it.
	await saveOutcomes(SYSTEM, DB, "o/r", { pr: 20, outcomes: [{ source: "review", finding: ref(one), outcome: "fixed" }] }, Date.now());
	const [later] = (await read<TaskReviews>(env, "o/r/tasks/9/reviews")).findings;
	assert.deepEqual([later?.outcome?.outcome, later?.others.length, later?.others.at(-1)?.source], ["open", 4, "review"]);

	const before = count(DB);
	for (const body of ["{oops", {}, { outcome: "great" }, { outcome: "fixed", note: "x".repeat(5001) }, { outcome: "fixed", note: 1 }]) assert.equal(await set(body), 400);
	assert.equal(await set({ outcome: "fixed" }, `${one}/2`), 400, "a rejected finding has no outcome");
	for (const path of [`${one}/9`, `${randomUUID()}/1`, "x/1", `${one}/x`]) assert.equal(await set({ outcome: "fixed" }, path), 404, path);
	assert.equal(await set({ outcome: "fixed" }, `${one}/1`, { origin: "https://evil.example" }), 403);
	assert.equal(count(DB), before);

	// The activity log says that it was done, on which task, and never the note.
	const rows = DB.raw.prepare("SELECT issue, outcome, message, data FROM activity WHERE kind = 'console.action' ORDER BY rowid").all();
	assert.deepEqual([rows[3]?.issue, rows[3]?.outcome, rows[3]?.message], [9, "ok", "Console set outcome on o/r #9"]);
	assert.ok(!JSON.stringify(rows).includes("Still there."));
});

test("no route reaches another repository's rows", async () => {
	const { env, DB } = setup();
	const now = Date.now();
	const secret = await review(DB, [finding(1)], {}, "o/secret");
	await saveFeedback(SYSTEM, DB, "o/secret", { pr: 20, issue: 9, answers: [], comments: [{ kind: "line", github_id: 1, author: "eve", path: null, line: null, body: "secret", url: "u", finding: null, created_at: now }] });
	await saveOutcomes(SYSTEM, DB, "o/secret", { pr: 20, outcomes: [{ source: "review", finding: ref(secret), outcome: "open" }] }, now);
	await merge(DB, 20, now, "o/secret");
	const outcome = { outcome: "wrong" };

	// Their repository isn't there, and in ours there is nothing of theirs, though the numbers are the same.
	for (const path of ["reviews", "tasks/9/reviews"]) assert.equal((await call(env, `o/secret/${path}`)).status, 404, path);
	assert.equal((await call(env, `o/secret/findings/${secret}/1/outcome`, outcome)).status, 404);
	assert.deepEqual(await read(env, "o/r/reviews"), { days: null, reviewed: 0, presets: [] });
	assert.deepEqual(await read(env, "o/r/tasks/9/reviews"), { pulls: [], findings: [], comments: [] });
	assert.equal((await call(env, `o/r/findings/${secret}/1/outcome`, outcome)).status, 404);

	// The data layer itself, whatever a route asks for.
	const user = { kind: "user" as const, login: "james", repos: ["o/r"], accounts: [] };
	assert.equal(await countPulls(user, DB, "o/secret"), 0);
	assert.equal(await reviewedPull(user, DB, "o/secret", secret), null);
	assert.equal((await storedTraces(user, DB, "o/secret", [secret])).size, 0);
	for (const rows of [
		mergedPulls(user, DB, "o/secret", 0), mergedReviews(user, DB, "o/secret", 0), mergedFindings(user, DB, "o/secret", 0), mergedOutcomes(user, DB, "o/secret", 0),
		taskPulls(user, DB, "o/secret", 9), taskComments(user, DB, "o/secret", 9), pullReviews(user, DB, "o/secret", 20), pullOutcomes(user, DB, "o/secret", 20),
	]) assert.deepEqual(await rows, []);
	assert.equal((await mergedOutcomes(SYSTEM, DB, "o/secret", 0)).length, 1, "while the rows are there");
	await assert.rejects(saveConsoleOutcome(user, DB, "o/secret", 20, ref(secret), { outcome: "wrong", note: null, by: "james" }, now), { status: 404 });
	assert.equal(count(DB), 1);

	assert.equal((await handleApi(new Request("https://c.example/api/repos/o/r/reviews"), env, github, fakeAuth())).status, 401);
});
