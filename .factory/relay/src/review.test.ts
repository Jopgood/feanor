import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { TaskState } from "../../runner/schemas/state.ts";
import { writeState } from "../../runner/state.ts";
import relay from "./index.ts";
import { ignoreReview, prCandidates } from "./review.ts";
import { d1, mockFetch, sentJson } from "./testing.ts";
import type { TestEnv } from "./testing.ts";

/** The dispatch body the relay sends. */
interface Dispatch {
	event_type: string;
	client_payload: { issue?: number };
}
interface Overrides {
	action?: string;
	review?: Record<string, unknown>;
	pull_request?: Record<string, unknown>;
}

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = (): TestEnv => {
	const e: TestEnv = {
		DB: d1(), GITHUB_REPO: "o/r", GITHUB_WEBHOOK_SECRET: "hook", GITHUB_APP_ID: "123",
		GITHUB_APP_PRIVATE_KEY: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	};
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	return e;
};

const URL_PR = "https://github.com/o/r/pull/7";
const payload = (over: Overrides = {}) => ({
	action: "submitted",
	installation: { id: 9 },
	repository: { full_name: "o/r" },
	review: { id: 55, state: "changes_requested", body: "fix it", author_association: "OWNER", user: { login: "jim", type: "User" }, ...over.review },
	pull_request: {
		number: 7, html_url: URL_PR, state: "open", body: "Closes #5", user: { type: "Bot" },
		head: { repo: { full_name: "o/r" } }, base: { repo: { full_name: "o/r" } }, ...over.pull_request,
	},
	...(over.action && { action: over.action }),
});
const post = (e: TestEnv, p: unknown, { delivery = "d1", sig }: { delivery?: string; sig?: string } = {}) => {
	const body = JSON.stringify(p);
	return relay.fetch(new Request("https://x/github", {
		method: "POST", body,
		headers: {
			"x-hub-signature-256": sig ?? `sha256=${createHmac("sha256", "hook").update(body).digest("hex")}`,
			"x-github-event": "pull_request_review", "x-github-delivery": delivery,
		},
	}), e);
};
const stateComment = (state: TaskState) => ({ id: 1, body: writeState(state) });

/** Mocks GitHub: issues = {n: {state, comments}}; returns the recorded calls. */
interface FakeIssue {
	state?: string;
	comments: { id: number; body: string }[];
}
function mockGithub(
	t: TestContext,
	{
		issues = {},
		open = null,
		reviewComments = [],
		dispatchStatus = 204,
	}: { issues?: Record<string, FakeIssue>; open?: unknown[] | null; reviewComments?: unknown[]; dispatchStatus?: number } = {},
) {
	const calls: { u: string; body: Dispatch | undefined }[] = [];
	mockFetch(t, async (u, init) => {
		calls.push({ u, body: sentJson<Dispatch | undefined>(init) });
		if (u.includes("/access_tokens")) return Response.json({ token: "ghs" }, { status: 201 });
		if (u.endsWith("/dispatches")) return new Response(null, { status: dispatchStatus });
		if (u.includes("/reviews/55/comments")) return Response.json(reviewComments);
		let m = /\/repos\/o\/r\/issues\/(\d+)\/comments/.exec(u);
		if (m) return Response.json(issues[m[1] ?? ""]?.comments ?? []);
		m = /\/repos\/o\/r\/issues\/(\d+)$/.exec(u);
		const issue = m && issues[m[1] ?? ""];
		if (m) return issue ? Response.json({ number: Number(m[1]), state: issue.state ?? "open" }) : new Response("{}", { status: 404 });
		if (u.includes("/repos/o/r/issues?")) return Response.json(open ?? Object.entries(issues).map(([n, i]) => ({ number: Number(n), state: i.state ?? "open" })));
		throw new Error(`unexpected ${u}`);
	});
	return calls;
}
const dispatches = (calls: { u: string; body: Dispatch | undefined }[]) => calls.filter((c) => c.u.endsWith("/dispatches"));
const task = (extra: TaskState = {}): TaskState => ({ outputs: { implement: { pr: URL_PR } }, thread: [], ...extra });

test("prCandidates reads tracking issue, Closes, Refs and Fixes", () => {
	assert.deepEqual(prCandidates("Tracking issue: #4\nCloses #5, refs #6 and fixes #5"), [4, 5, 6]);
	assert.deepEqual(prCandidates(null), []);
});

test("ignoreReview: trust, state of the PR, forks, action", () => {
	assert.equal(ignoreReview(payload()), null);
	assert.ok(ignoreReview(payload({ action: "edited" })));
	assert.ok(ignoreReview(payload({ action: "dismissed" })));
	assert.ok(ignoreReview(payload({ review: { user: { login: "b", type: "Bot" } } })));
	for (const a of ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR"])
		assert.ok(ignoreReview(payload({ review: { author_association: a } })), a);
	for (const a of ["OWNER", "MEMBER", "COLLABORATOR"]) assert.equal(ignoreReview(payload({ review: { author_association: a } })), null);
	assert.ok(ignoreReview(payload({ pull_request: { state: "closed" } })));
	assert.ok(ignoreReview(payload({ pull_request: { head: { repo: { full_name: "x/r" } } } })));
	assert.ok(ignoreReview(payload({ pull_request: { head: { repo: null } } })));
});

test("a bad signature is a 401 and dispatches nothing", async (t) => {
	const calls = mockGithub(t);
	assert.equal((await post(env(), payload(), { sig: "sha256=bad" })).status, 401);
	assert.equal(calls.length, 0);
});

test("a review maps via description plus task state and dispatches the issue, PR and review", async (t) => {
	const e = env();
	const calls = mockGithub(t, { issues: { 5: { comments: [stateComment(task())] } } });
	const res = await post(e, payload());
	assert.equal(res.status, 202);
	assert.deepEqual(dispatches(calls)[0]?.body, {
		event_type: "github-review",
		client_payload: { issue: 5, pr: 7, review: 55, reviewer: "jim", state: "changes_requested", repo: "o/r" },
	});
});

test("a description naming a task whose state lacks the PR is rejected", async (t) => {
	const e = env();
	const calls = mockGithub(t, { issues: { 5: { comments: [stateComment(task({ outputs: { implement: { pr: "https://github.com/o/r/pull/99" } } }))] } } });
	const res = await post(e, payload({ pull_request: { user: { type: "User" } } }));
	assert.equal(await res.text(), "ignored: no task");
	assert.equal(dispatches(calls).length, 0);
});

test("a session row plus a bot-opened PR confirms a candidate", async (t) => {
	const e = env();
	e.DB.raw.exec("INSERT INTO sessions VALUES ('L1', 'o/r', 5, 'a')");
	const calls = mockGithub(t, { issues: { 5: { comments: [] } } });
	assert.equal((await post(e, payload())).status, 202);
	assert.equal(dispatches(calls)[0]?.body?.client_payload.issue, 5);
	// A person's PR with the same description is not enough.
	const e2 = env();
	e2.DB.raw.exec("INSERT INTO sessions VALUES ('L1', 'o/r', 5, 'a')");
	mockGithub(t, { issues: { 5: { comments: [] } } });
	assert.equal(await (await post(e2, payload({ pull_request: { user: { type: "User" } } }))).text(), "ignored: no task");
});

test("an open-issue scan finds the task when the description is wrong", async (t) => {
	const e = env();
	const calls = mockGithub(t, { issues: { 3: { comments: [] }, 8: { comments: [stateComment(task({ spec_pr: URL_PR, outputs: { spec: { spec_pr: URL_PR } } }))] } } });
	assert.equal((await post(e, payload({ pull_request: { body: "no link" } }))).status, 202);
	assert.equal(dispatches(calls)[0]?.body?.client_payload.issue, 8);
});

test("a stopped task or a closed issue is ignored", async (t) => {
	let calls = mockGithub(t, { issues: { 5: { comments: [stateComment(task({ stopped: true }))] } }, open: [] });
	assert.equal(await (await post(env(), payload())).text(), "ignored: no task");
	assert.equal(dispatches(calls).length, 0);
	calls = mockGithub(t, { issues: { 5: { state: "closed", comments: [stateComment(task())] } }, open: [] });
	assert.equal(await (await post(env(), payload())).text(), "ignored: no task");
	assert.equal(dispatches(calls).length, 0);
});

test("an empty approval does nothing; an approval with body or line comments counts", async (t) => {
	const issues = { 5: { comments: [stateComment(task())] } };
	const approved = payload({ review: { state: "approved", body: "" } });
	let calls = mockGithub(t, { issues });
	assert.equal(await (await post(env(), approved)).text(), "ignored: empty approval");
	assert.equal(dispatches(calls).length, 0);
	calls = mockGithub(t, { issues, reviewComments: [{ id: 1 }] });
	assert.equal((await post(env(), approved)).status, 202);
	calls = mockGithub(t, { issues });
	assert.equal((await post(env(), payload({ review: { state: "approved", body: "lgtm" } }))).status, 202);
});

test("a repeated delivery dispatches once; a failed dispatch frees the delivery", async (t) => {
	const e = env();
	const issues = { 5: { comments: [stateComment(task())] } };
	let calls = mockGithub(t, { issues });
	assert.equal((await post(e, payload())).status, 202);
	assert.equal(await (await post(e, payload())).text(), "duplicate");
	assert.equal(dispatches(calls).length, 1);
	calls = mockGithub(t, { issues, dispatchStatus: 500 });
	assert.equal((await post(e, payload(), { delivery: "d2" })).status, 502);
	assert.equal(e.DB.raw.prepare("select count(*) n from events where delivery_id = 'd2'").get()?.n, 0);
	calls = mockGithub(t, { issues });
	assert.equal((await post(e, payload(), { delivery: "d2" })).status, 202);
});

test("a repository without the App installed is ignored", async (t) => {
	const e = env();
	e.DB.raw.exec("DELETE FROM installations");
	const calls = mockGithub(t);
	assert.equal(await (await post(e, payload())).text(), "ignored: not installed");
	assert.equal(calls.length, 0);
});

// ---------- activity rows ----------

const activity = (e: TestEnv) => e.DB.raw.prepare("SELECT kind, outcome, source, repo, issue, delivery_id, message, data FROM activity ORDER BY id").all();

test("a review writes webhook.received and dispatch.sent with the IDs, and no review text", async (t) => {
	const e = env();
	mockGithub(t, { issues: { 5: { comments: [stateComment(task())] } } });
	await post(e, payload({ review: { body: "PRIVATE REVIEW TEXT" } }));
	const rows = activity(e);
	assert.deepEqual(rows.map((r) => r.kind), ["webhook.received", "dispatch.sent"]);
	assert.ok(rows.every((r) => r.source === "github" && r.repo === "o/r" && r.delivery_id === "d1"));
	assert.equal(rows[1]?.issue, 5);
	assert.equal(rows[1]?.message, "Dispatched github-review to o/r #5");
	assert.ok(!JSON.stringify(rows).includes("PRIVATE REVIEW TEXT"));
});

test("a refused review, a bad signature and a failed dispatch each write their row", async (t) => {
	const e = env();
	mockGithub(t, { issues: { 5: { comments: [stateComment(task())] } }, dispatchStatus: 500 });
	await post(e, payload(), { sig: "sha256=bad" });
	await post(e, payload({ review: { user: { login: "bot", type: "Bot" } } }), { delivery: "d2" });
	await post(e, payload(), { delivery: "d3" });
	const rows = activity(e);
	const kinds = rows.map((r) => `${r.kind}:${r.outcome}`);
	assert.deepEqual(kinds, ["webhook.rejected:failed", "webhook.received:ok", "webhook.ignored:skipped", "webhook.received:ok", "dispatch.failed:failed", "error:failed"]);
	assert.deepEqual(JSON.parse(String(rows[0]?.data)), { reason: "bad signature", status: 401 });
	assert.equal(JSON.parse(String(rows[2]?.data)).reason, "bot reviewer");
	assert.equal(JSON.parse(String(rows[4]?.data)).status, 500);
});

test("a review's dispatch is tagged with where its task came from", async (t) => {
	const tags = (e: TestEnv) => ({ ...e.DB.raw.prepare("SELECT integration, account, external_ref, external_session FROM activity WHERE kind = 'dispatch.sent' AND source = 'github'").get() });
	const issues = { 5: { comments: [stateComment(task())] } };
	const linear = env();
	linear.DB.raw.exec("INSERT INTO sessions VALUES ('L1', 'o/r', 5, 'sess1')");
	linear.DB.raw.exec("INSERT INTO activity (id, at, level, source, kind, outcome, integration, account, external_ref, repo, issue, message) VALUES ('01', 1, 'info', 'linear', 'dispatch.sent', 'ok', 'linear', 'org1', 'JOP-1', 'o/r', 5, 'm')");
	mockGithub(t, { issues });
	assert.equal((await post(linear, payload())).status, 202);
	assert.deepEqual(tags(linear), { integration: "linear", account: "org1", external_ref: "JOP-1", external_session: "sess1" });

	const github = env();
	mockGithub(t, { issues });
	assert.equal((await post(github, payload())).status, 202);
	assert.deepEqual(tags(github), { integration: "github", account: null, external_ref: null, external_session: null });

	// A lookup that fails is a warning; the review still goes to its task.
	const broken = env();
	broken.DB.raw.exec("DROP TABLE task_origins");
	const calls = mockGithub(t, { issues });
	assert.equal((await post(broken, payload())).status, 202);
	assert.equal(dispatches(calls).length, 1);
	assert.equal(tags(broken).integration, "github");
	assert.equal(broken.DB.raw.prepare("SELECT level FROM activity WHERE kind = 'error'").get()?.level, "warn");
});
