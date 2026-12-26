// Outcomes and comments (specs/review-measures.md, behaviors 4–7, 10 and 11): what a run writes and
// reads back, that repeats add nothing, and that it reaches only its own repository's.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { FeedbackResponse } from "../../runner/schemas/feedback.ts";
import type { CommentAnswer, FeedbackUpload, FindingRef, NewOutcome, OutcomeSource, OutcomesUpload, ReviewComment } from "../../runner/schemas/feedback.ts";
import type { Finding, Review } from "../../runner/schemas/review.ts";
import { runAccess, systemAccess } from "./data/access.ts";
import { currentOutcome, pullOutcomes, saveOutcomes } from "./data/outcomes.ts";
import { saveFeedback, unansweredComments } from "./data/review-comments.ts";
import { pullFindings, saveReview } from "./data/reviews.ts";
import relay from "./index.ts";
import { d1, fakeOidc, mockFetch } from "./testing.ts";
import type { TestEnv } from "./testing.ts";

const ORIGIN = "https://relay.example";
const { token, jwks } = fakeOidc(ORIGIN);
const SYSTEM = systemAccess("test");
const T0 = Date.UTC(2026, 11, 20, 9, 0);
const sha = (c: string) => c.repeat(40);

function setup(t: TestContext) {
	const env: TestEnv = { DB: d1() };
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r'), (2, 'o/secret')");
	mockFetch(t, () => Response.json(jwks));
	return { env, count: (table: string) => Number(env.DB.raw.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n) };
}

const mine = () => token({ run_id: 77 });
const theirs = () => token({ run_id: 78, repository: "o/secret" });
const post = async (env: TestEnv, route: "outcomes" | "feedback", body: unknown, tok: string | null = mine()) =>
	(await relay.fetch(new Request(`${ORIGIN}/runner/${route}`, { method: "POST", headers: tok === null ? {} : { authorization: `Bearer ${tok}` }, body: typeof body === "string" ? body : JSON.stringify(body) }), env)).status;
const get = (env: TestEnv, query = "?pr=20", tok: string | null = mine()) => relay.fetch(new Request(`${ORIGIN}/runner/feedback${query}`, { headers: tok === null ? {} : { authorization: `Bearer ${tok}` } }), env);
const read = async (env: TestEnv, tok = mine(), query = "?pr=20") => {
	const r = await get(env, query, tok);
	assert.equal(r.status, 200);
	return FeedbackResponse.parse(await r.json());
};

const finding = (seq: number, over: Partial<Finding> = {}): Finding => ({
	seq, lens: "regressions", verdict: "bug", severity: "high", file: "src/a.ts", line: 12, title: `Finding ${seq}`, detail: "It throws.", agreed: true, votes_real: 2, votes: [], carried_from: null, ...over,
});
/** Stores a review and gives its ID. */
async function review(env: TestEnv, findings: Finding[], over: Partial<Review> = {}, repo = "o/r", at = T0): Promise<string> {
	const id = randomUUID();
	const r = { id, issue: 9, pr: 20, run_url: "https://github.com/o/r/actions/runs/77", round: 1, base_sha: sha("a"), head_sha: sha("b"), full_diff: true, outcome: "fix" as const, ...over };
	assert.ok(await saveReview(SYSTEM, env.DB, repo, { review: r, findings }, at));
	return id;
}
const ref = (review_id: string, seq = 0): FindingRef => ({ review_id, seq });

const reviewed = (f: FindingRef, outcome: "fixed" | "wrong" | "open", over: object = {}): NewOutcome => ({ source: "review", finding: f, outcome, ...over });
const implemented = (f: FindingRef, commit_sha: string, over: object = {}): NewOutcome => ({ source: "implement", finding: f, outcome: "fixed", commit_sha, ...over });
const replied = (f: FindingRef, outcome: "wrong" | "unimportant", github_id: number, over: object = {}): NewOutcome => ({ source: "reply", finding: f, outcome, comment: { kind: "line", github_id }, set_by: "james", ...over });
const history = (env: TestEnv) => env.DB.raw.prepare("SELECT source, outcome FROM finding_outcomes ORDER BY id").all().map((r) => `${r.source} ${r.outcome}`);

const comment = (github_id: number, over: Partial<ReviewComment> = {}): ReviewComment => ({
	kind: "line", github_id, author: "james", path: "src/a.ts", line: 12, body: "é \"this\" is wrong\n", url: `https://github.com/o/r/pull/20#discussion_r${github_id}`, finding: null, created_at: T0 + github_id, ...over,
});

test("an outcome belongs to the finding as first reported, through three rounds", async (t) => {
	const { env } = setup(t);
	const one = await review(env, [finding(0), finding(1, { agreed: false }), finding(2, { verdict: "nit" })]);
	const two = await review(env, [finding(0, { carried_from: ref(one) }), finding(1, { file: "src/b.ts" })], { round: 2 }, "o/r", T0 + 1);
	const three = await review(env, [finding(5, { carried_from: ref(two), agreed: false })], { round: 3 }, "o/r", T0 + 2);

	assert.equal(await post(env, "outcomes", { pr: 20, outcomes: [reviewed(ref(three, 5), "fixed", { note: "Gone.", commit_sha: sha("c") })] }), 200);
	const { findings } = await read(env);
	// Each finding once: neither the carried copies nor the rejected one.
	assert.deepEqual(findings.map((f) => [f.review_id, f.seq, f.verdict, f.outcome?.outcome ?? null]), [[one, 0, "bug", "fixed"], [one, 2, "nit", null], [two, 1, "bug", null]]);
	const { created_at, ...outcome } = findings[0]?.outcome ?? { created_at: 0 };
	assert.ok(created_at > T0);
	assert.deepEqual(outcome, { outcome: "fixed", source: "review", set_by: null, note: "Gone.", commit_sha: sha("c"), trace_id: null });
});

test("a finding carried from one that isn't stored here counts as first reported, and a loop ends", async (t) => {
	const { env } = setup(t);
	const id = await review(env, [finding(0, { carried_from: ref(randomUUID(), 3) })]);
	assert.equal(await post(env, "outcomes", { pr: 20, outcomes: [reviewed(ref(id), "open")] }), 200);
	assert.equal((await read(env)).findings[0]?.outcome?.outcome, "open");
	env.DB.raw.prepare("UPDATE findings SET carried_from = ?").run(JSON.stringify(ref(id)));
	assert.equal((await read(env)).findings.length, 1);
});

test("the latest outcome set by a person counts, else the factory's latest", async (t) => {
	const { env } = setup(t);
	const f = ref(await review(env, [finding(0)]));
	const now = async () => (await read(env)).findings[0]?.outcome?.outcome;
	const set = async (o: NewOutcome) => assert.equal(await post(env, "outcomes", { pr: 20, outcomes: [o] }), 200);
	await set(implemented(f, sha("1")));
	assert.equal(await now(), "fixed");
	await set(reviewed(f, "open"));
	assert.equal(await now(), "open");
	await set(replied(f, "wrong", 1));
	await set(replied(f, "unimportant", 2));
	await set(reviewed(f, "fixed"));
	assert.equal(await now(), "unimportant", "an automatic outcome doesn't replace a person's");
	assert.equal(history(env).length, 5, "and every one is kept");

	const h = (...sources: OutcomeSource[]) => currentOutcome(sources.map((source, n) => ({ source, n })))?.n;
	assert.deepEqual([h(), h("review", "implement"), h("console", "reply", "review"), h("reply", "console", "implement")], [undefined, 1, 1, 1]);
});

test("a repeated outcome adds nothing, and fixed, open, fixed again is kept", async (t) => {
	const { env } = setup(t);
	const f = ref(await review(env, [finding(0)]));
	const trace = randomUUID();
	const send = async (...outcomes: NewOutcome[]) => assert.equal(await post(env, "outcomes", { pr: 20, outcomes }), 200);
	await send(implemented(f, sha("1")), implemented(f, sha("1")));
	await send(implemented(f, sha("1"), { trace_id: randomUUID() }));
	assert.deepEqual(history(env), ["implement fixed"]);
	await send(reviewed(f, "open", { trace_id: trace }));
	await send(reviewed(f, "open", { trace_id: trace }));
	await send(reviewed(f, "open"));
	await send(implemented(f, sha("1")));
	assert.deepEqual(history(env), ["implement fixed", "review open"], "the first fix again isn't a new one");
	await send(implemented(f, sha("2")));
	await send(reviewed(f, "open", { trace_id: trace }));
	assert.deepEqual(history(env), ["implement fixed", "review open", "implement fixed"], "nor is a late retry of the review");
	await send(reviewed(f, "open", { trace_id: randomUUID() }));
	assert.equal(history(env).length, 4);

	// One per finding and comment; GitHub numbers summaries and line comments apart.
	await send(replied(f, "wrong", 7), replied(f, "wrong", 7), replied(f, "unimportant", 7));
	await send(replied(f, "wrong", 7, { comment: { kind: "review", github_id: 7 } }));
	assert.deepEqual(history(env).slice(4), ["reply wrong", "reply wrong"]);
});

test("outcomes are stored all or none, and not for a rejected finding or another pull request's", async (t) => {
	const { env, count } = setup(t);
	const id = await review(env, [finding(0), finding(1, { agreed: false })]);
	const other = await review(env, [finding(0)], { pr: 21 });
	const good = reviewed(ref(id), "fixed");
	assert.equal(await post(env, "outcomes", { pr: 20, outcomes: [good, reviewed(ref(id, 1), "wrong")] }), 400);
	for (const f of [ref(id, 9), ref(randomUUID()), ref(other)]) assert.equal(await post(env, "outcomes", { pr: 20, outcomes: [good, reviewed(f, "fixed")] }), 404);
	assert.equal(count("finding_outcomes"), 0);
	assert.equal(await post(env, "outcomes", { pr: 20, outcomes: [] }), 200);
});

test("comments are recorded once, linked to their finding, and leave the list when answered", async (t) => {
	const { env } = setup(t);
	const one = await review(env, [finding(0)]);
	const two = await review(env, [finding(3, { carried_from: ref(one) })], { round: 2 }, "o/r", T0 + 1);
	const summary = comment(5, { kind: "review", path: null, line: null });
	const reply = comment(6, { finding: ref(two, 3) });
	const lost = comment(8, { finding: ref(randomUUID()) });
	assert.equal(await post(env, "feedback", { pr: 20, issue: 12, comments: [lost, reply, summary] }), 200);
	const stored = [summary, { ...reply, finding: ref(one) }, { ...lost, finding: null }];
	assert.deepEqual((await read(env)).comments, stored);

	const trace_id = randomUUID();
	const answer: CommentAnswer = { kind: "line", github_id: 6, result: "changed", note: "Guarded.", commit_sha: sha("d"), trace_id };
	// A new comment can come with its answer.
	assert.equal(await post(env, "feedback", { pr: 20, comments: [comment(9)], answers: [answer, { kind: "line", github_id: 9, result: "unchanged" }] }), 200);
	assert.deepEqual((await read(env)).comments, [stored[0], stored[2]]);

	// Sent again, neither the text nor the answer changes.
	assert.equal(await post(env, "feedback", { pr: 20, comments: [{ ...reply, body: "edited" }], answers: [{ ...answer, result: "unchanged", note: null }] }), 200);
	const row = env.DB.raw.prepare("SELECT * FROM review_comments WHERE kind = 'line' AND github_id = 6").get();
	assert.deepEqual({ ...row }, {
		repo: "o/r", kind: "line", github_id: 6, pr: 20, issue: 12, author: "james", path: "src/a.ts", line: 12, body: reply.body, url: reply.url, review_id: one, seq: 0, created_at: reply.created_at,
		result: "changed", note: "Guarded.", commit_sha: sha("d"), trace_id,
	});
	// Without a task, a comment gets its pull request's.
	assert.equal(env.DB.raw.prepare("SELECT issue FROM review_comments WHERE github_id = 9").get()?.issue, 9);
	assert.equal(await post(env, "feedback", { pr: 99, comments: [comment(10)] }), 200);
	assert.equal(env.DB.raw.prepare("SELECT issue FROM review_comments WHERE github_id = 10").get()?.issue, null);
});

test("an answer to a comment the pull request doesn't have stores nothing", async (t) => {
	const { env, count } = setup(t);
	assert.equal(await post(env, "feedback", { pr: 21, comments: [comment(1)] }), 200);
	const answer = (over: object) => ({ kind: "line", github_id: 1, result: "changed", ...over });
	for (const a of [answer({}), answer({ github_id: 2 }), answer({ github_id: 3, kind: "review" })]) assert.equal(await post(env, "feedback", { pr: 20, comments: [comment(3)], answers: [a] }), 404);
	assert.equal(count("review_comments"), 1);
	assert.equal((await read(env, mine(), "?pr=21")).comments.length, 1, "nor is the other pull request's answered");
});

test("another repository's outcomes and comments can't be read or written", async (t) => {
	const { env, count } = setup(t);
	const secret = ref(await review(env, [finding(0)], {}, "o/secret"));
	const own = ref(await review(env, [finding(0, { carried_from: secret })]));
	assert.equal(await post(env, "outcomes", { pr: 20, outcomes: [reviewed(secret, "open")] }, theirs()), 200);
	assert.equal(await post(env, "feedback", { pr: 20, comments: [comment(1, { finding: secret })] }, theirs()), 200);
	const before = await read(env, theirs());
	assert.equal(before.findings[0]?.outcome?.outcome, "open");

	const got = await read(env);
	assert.deepEqual([got.findings.map((f) => [f.review_id, f.outcome]), got.comments], [[[own.review_id, null]], []]);
	assert.equal(await post(env, "outcomes", { pr: 20, outcomes: [reviewed(secret, "wrong")] }), 404);
	assert.equal(await post(env, "feedback", { pr: 20, answers: [{ kind: "line", github_id: 1, result: "changed" }] }), 404);
	// Carried from their finding, ours is our own; and a comment can't be linked to theirs.
	assert.equal(await post(env, "outcomes", { pr: 20, outcomes: [reviewed(own, "fixed")] }), 200);
	assert.equal(await post(env, "feedback", { pr: 20, comments: [comment(1, { finding: secret, body: "ours" })] }), 200);
	assert.equal((await read(env)).comments[0]?.finding, null);
	assert.deepEqual(await read(env, theirs()), before);
	assert.deepEqual([count("finding_outcomes"), count("review_comments")], [2, 2]);

	// The data layer itself, whatever a route asks for.
	const user = { kind: "user" as const, login: "james", repos: ["o/r"], accounts: [] };
	for (const access of [runAccess({ repo: "o/r", runId: "77" }), user]) {
		assert.deepEqual(await pullFindings(access, env.DB, "o/secret", 20), []);
		assert.deepEqual(await pullOutcomes(access, env.DB, "o/secret", 20), []);
		assert.deepEqual(await unansweredComments(access, env.DB, "o/secret", 20), []);
		await assert.rejects(saveOutcomes(access, env.DB, "o/secret", { pr: 20, outcomes: [reviewed(secret, "wrong")] }, T0), { status: 404 });
		await assert.rejects(saveFeedback(access, env.DB, "o/secret", { pr: 20, comments: [comment(2)], answers: [] }), { status: 404 });
	}
	assert.deepEqual([count("finding_outcomes"), count("review_comments")], [2, 2]);
});

test("the routes refuse a bad token, a repository without the App, bad bodies and bad queries", async (t) => {
	const { env, count } = setup(t);
	const f = ref(await review(env, [finding(0)]));
	const outcomes: OutcomesUpload = { pr: 20, outcomes: [reviewed(f, "fixed")] };
	const feedback: FeedbackUpload = { pr: 20, comments: [comment(1)], answers: [] };
	const elsewhere = token({ job_workflow_ref: "o/r/.github/workflows/x.yml@refs/heads/main" });
	const none = token({ repository: "o/none" });
	for (const [tok, status] of [[null, 401], [elsewhere, 403], [none, 403]] as const) {
		assert.equal(await post(env, "outcomes", outcomes, tok), status);
		assert.equal(await post(env, "feedback", feedback, tok), status);
	}
	assert.deepEqual([(await get(env, "?pr=20", null)).status, (await get(env, "?pr=20", elsewhere)).status], [401, 403]);

	const one = (o: object) => ({ pr: 20, outcomes: [o] });
	for (const b of [
		"{oops", {}, one({ ...reviewed(f, "fixed"), source: "console" }), one({ ...reviewed(f, "fixed"), outcome: "unimportant" }), one({ source: "implement", finding: f, outcome: "fixed" }),
		one({ source: "reply", finding: f, outcome: "wrong", set_by: "james" }), one({ ...replied(f, "wrong", 1), outcome: "fixed" }), one({ ...replied(f, "wrong", 1), set_by: undefined }),
		one(reviewed(f, "fixed", { commit_sha: "abc1234" })), { pr: 0, outcomes: [] }, { pr: 20, outcomes: Array(201).fill(reviewed(f, "fixed")) },
	]) assert.equal(await post(env, "outcomes", b), 400, JSON.stringify(b).slice(0, 200));
	for (const b of ["{oops", {}, { pr: 20, comments: [comment(0)] }, { pr: 20, comments: [comment(1, { body: "" })] }, { pr: 20, answers: [{ kind: "line", github_id: 1, result: "done" }] }])
		assert.equal(await post(env, "feedback", b), 400, JSON.stringify(b).slice(0, 200));
	assert.deepEqual([count("finding_outcomes"), count("review_comments")], [0, 0]);
	for (const q of ["", "?pr=0", "?pr=x"]) assert.equal((await get(env, q)).status, 400, q);
});
