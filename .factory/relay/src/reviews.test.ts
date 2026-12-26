// Stored reviews (specs/review-stage.md, Validation: Relay): what a run writes and reads back, and
// that it reaches only its own repository's.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { type Finding, MAX_DETAIL, MAX_FINDINGS, type Review, ReviewsResponse, type ReviewUpload } from "../../runner/schemas/review.ts";
import { runAccess, systemAccess } from "./data/access.ts";
import { lastReviewedSha, saveReview, taskReviews } from "./data/reviews.ts";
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
	mockFetch(t, (url) => {
		assert.match(url, /\/\.well-known\/jwks$/, "nothing else is fetched");
		return Response.json(jwks);
	});
	return { env, count: (table: string) => Number(env.DB.raw.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n) };
}

const finding = (seq: number, over: Partial<Finding> = {}): Finding => ({
	seq, lens: "regressions", verdict: "bug", severity: "high", file: "src/a.ts", line: 12, title: `Finding ${seq}`, detail: "é \"quoted\"\n", agreed: true, votes_real: 2,
	votes: [
		{ verifier: 1, real: true, verdict: "bug", severity: "high", reason: "It throws." },
		{ verifier: 2, real: true, verdict: "bug", severity: "low", reason: "" },
		{ verifier: 3, real: false, verdict: "nit", severity: "low", reason: "Guarded above." },
	],
	carried_from: null, ...over,
});
/** What a runner from before `0012_review_outcomes.sql` doesn't send. */
const UNSENT = { preset: null, trace_id: null, settings: null };
const upload = (over: Partial<Review> = {}, findings: Finding[] = [finding(0), finding(1, { agreed: false, votes_real: 0, votes: [], line: null, carried_from: { review_id: randomUUID(), seq: 4 } })]): ReviewUpload => ({
	review: { ...UNSENT, id: randomUUID(), issue: 9, pr: 20, run_url: "https://github.com/o/r/actions/runs/77", round: 1, base_sha: sha("a"), head_sha: sha("b"), full_diff: true, outcome: "fix", ...over },
	findings,
});

const run = (over: Record<string, unknown> = {}) => token({ run_id: 77, ...over });
const theirs = () => run({ repository: "o/secret" });
const post = (env: TestEnv, body: unknown, tok: string | null = run()) =>
	relay.fetch(new Request(`${ORIGIN}/runner/reviews`, { method: "POST", headers: tok === null ? {} : { authorization: `Bearer ${tok}` }, body: typeof body === "string" ? body : JSON.stringify(body) }), env);
const get = (env: TestEnv, query: string, tok: string | null = run()) => relay.fetch(new Request(`${ORIGIN}/runner/reviews${query}`, { headers: tok === null ? {} : { authorization: `Bearer ${tok}` } }), env);
const read = async (env: TestEnv, query = "?pr=20&issue=9", tok = run()) => {
	const r = await get(env, query, tok);
	assert.equal(r.status, 200);
	return ReviewsResponse.parse(await r.json());
};
/** What the relay answers for an upload: the same, without its clock. */
const plain = ({ reviews }: ReviewsResponse) => reviews.map(({ created_at: _, findings, ...review }) => ({ review, findings }));

test("a review and its findings are stored and read back, for the token's repository", async (t) => {
	const { env } = setup(t);
	assert.deepEqual(await read(env), { last_reviewed_sha: null, reviews: [] });
	const one = upload();
	const two = upload({ round: 2, base_sha: sha("b"), head_sha: sha("c"), full_diff: false, outcome: "done" }, []);
	const before = Date.now();
	// A `repo` in the body is ignored: the token's counts, in lowercase.
	assert.equal((await post(env, { ...one, review: { ...one.review, repo: "o/secret" } }, run({ repository: "O/R" }))).status, 200);
	assert.equal((await post(env, two)).status, 200);
	const got = await read(env);
	assert.equal(got.last_reviewed_sha, sha("c"));
	assert.deepEqual(plain(got), [one, two]);
	assert.ok(got.reviews.every((r) => r.created_at >= before && r.created_at <= Date.now()));
	assert.deepEqual({ ...env.DB.raw.prepare("SELECT DISTINCT repo FROM reviews").get() }, { repo: "o/r" });
	// Read back whatever case the token's repository has.
	assert.deepEqual(plain(await read(env, undefined, run({ repository: "O/R" }))), [one, two]);
});

test("a review keeps its preset, trace and settings, and one sent without them reads back null", async (t) => {
	const { env } = setup(t);
	const settings = { model: "opus", effort: null, lenses: ["regressions", "intent"], verifiers: 3, quorum: 2, budget_usd: 10 };
	const full = upload({ preset: "pipeline", trace_id: randomUUID(), settings });
	const { preset: _p, trace_id: _t, settings: _s, ...old } = upload({ round: 2 }).review;
	assert.equal((await post(env, full)).status, 200);
	assert.equal((await post(env, { review: old, findings: [] })).status, 200);
	assert.deepEqual(plain(await read(env)), [full, { review: { ...old, ...UNSENT }, findings: [] }]);
	assert.equal((await post(env, upload({ settings: { ...settings, quorum: 0 } }))).status, 400);
});

test("the last reviewed commit is the pull request's, in any task, and skips failed reviews", async (t) => {
	const { env } = setup(t);
	const save = (over: Partial<Review>, at: number) => saveReview(SYSTEM, env.DB, "o/r", upload(over), at);
	await save({ issue: 8, head_sha: sha("1") }, T0);
	await save({ head_sha: sha("2") }, T0 + 2);
	await save({ head_sha: sha("3"), outcome: "failed" }, T0 + 3);
	await save({ pr: 21, head_sha: sha("4"), outcome: "failed" }, T0 + 4);
	// Stored last, but older by the clock.
	await save({ issue: 8, head_sha: sha("5") }, T0 + 1);

	const heads = async (query: string) => {
		const r = await read(env, query);
		return [r.last_reviewed_sha, r.reviews.map((x) => x.head_sha)];
	};
	assert.deepEqual(await heads("?pr=20&issue=9"), [sha("2"), [sha("2"), sha("3"), sha("4")]]);
	assert.deepEqual(await heads("?pr=20&issue=8"), [sha("2"), [sha("1"), sha("5")]]);
	assert.deepEqual(await heads("?pr=21&issue=1"), [null, []]);
	// In the same millisecond, the one stored later.
	await save({ head_sha: sha("6") }, T0 + 2);
	assert.equal((await read(env)).last_reviewed_sha, sha("6"));
});

test("another repository's reviews can't be read or written", async (t) => {
	const { env, count } = setup(t);
	const secret = upload();
	assert.equal((await post(env, secret, theirs())).status, 200);

	assert.deepEqual(await read(env), { last_reviewed_sha: null, reviews: [] });
	// Reusing its ID neither replaces it nor adds findings to it.
	assert.equal((await post(env, upload({ id: secret.review.id, round: 5 }, [finding(7)]))).status, 404);
	assert.deepEqual([count("reviews"), count("findings")], [1, 2]);
	assert.deepEqual(plain(await read(env, undefined, theirs())), [secret]);

	// The data layer itself, whatever a route asks for.
	const user = { kind: "user", login: "james", repos: ["o/r"], accounts: [] } as const;
	for (const mine of [runAccess({ repo: "o/r", runId: "77" }), { ...user, repos: [...user.repos], accounts: [] }]) {
		assert.equal(await lastReviewedSha(mine, env.DB, "o/secret", 20), null);
		assert.deepEqual(await taskReviews(mine, env.DB, "o/secret", 9), []);
		await assert.rejects(saveReview(mine, env.DB, "o/secret", upload(), T0), { status: 404 });
	}
	assert.equal(count("reviews"), 1);
});

test("a repeated ID is a 409, and leaves the first as it was", async (t) => {
	const { env, count } = setup(t);
	const body = upload();
	assert.equal((await post(env, body)).status, 200);
	assert.equal((await post(env, body)).status, 409);
	assert.equal((await post(env, upload({ id: body.review.id, head_sha: sha("f") }, [finding(9)]))).status, 409);
	assert.deepEqual(plain(await read(env)), [body]);
	assert.equal(count("findings"), 2);
});

test("a review whose findings can't be stored isn't stored either", async (t) => {
	const { env, count } = setup(t);
	const body = upload();
	// Past the route's schema, so the findings' insert is what fails.
	await assert.rejects(saveReview(SYSTEM, env.DB, "o/r", { ...body, findings: [finding(0), finding(0)] }, T0), /UNIQUE/);
	assert.deepEqual([count("reviews"), count("findings"), count("pull_requests")], [0, 0, 0]);
	assert.equal((await post(env, body)).status, 200, "and it can be sent again");
});

test("the largest review is stored whole, in several inserts", async (t) => {
	const { env } = setup(t);
	const body = upload({}, Array.from({ length: MAX_FINDINGS }, (_, i) => finding(i, { detail: "漢".repeat(MAX_DETAIL) })));
	assert.equal((await post(env, body)).status, 200);
	assert.deepEqual(plain(await read(env)), [body]);
	assert.equal((await post(env, upload({}, [...body.findings, finding(MAX_FINDINGS)]))).status, 400);
});

test("the routes refuse a bad token, a repository without the App, bad bodies and bad queries", async (t) => {
	const { env, count } = setup(t);
	const body = upload();
	const elsewhere = run({ job_workflow_ref: "o/r/.github/workflows/x.yml@refs/heads/main" });
	assert.equal((await post(env, body, null)).status, 401);
	assert.equal((await get(env, "?pr=20&issue=9", null)).status, 401);
	assert.equal((await post(env, body, elsewhere)).status, 403);
	assert.equal((await get(env, "?pr=20&issue=9", elsewhere)).status, 403);
	assert.equal((await post(env, body, run({ repository: "o/none" }))).status, 403);
	const bad = [
		"{oops", {}, { review: body.review }, upload({ id: "1" }), upload({ issue: 0 }), upload({ pr: 1.5 }), upload({ round: 0 }), upload({ head_sha: "abc1234" }),
		{ ...body, review: { ...body.review, outcome: "clean" } }, { ...body, review: { ...body.review, full_diff: 1 } },
		upload({}, [finding(0), finding(0)]), upload({}, [finding(-1)]), upload({}, [finding(0, { file: "" })]), upload({}, [finding(0, { line: 0 })]), upload({}, [finding(0, { detail: "x".repeat(MAX_DETAIL + 1) })]),
	];
	for (const b of bad) assert.equal((await post(env, b)).status, 400, JSON.stringify(b).slice(0, 200));
	assert.equal(count("reviews"), 0);
	for (const q of ["", "?pr=20", "?issue=9", "?pr=0&issue=9", "?pr=20&issue=-1", "?pr=x&issue=9", "?pr=1e1&issue=9", "?pr=20&issue=99999999999999999999"]) assert.equal((await get(env, q)).status, 400, q);
});
