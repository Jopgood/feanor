import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { writeState } from "../../runner/state.mjs";
import relay from "./index.js";
import { ignoreReview, prCandidates } from "./review.js";

function d1() {
	const db = new DatabaseSync(":memory:");
	for (const f of ["0001_init.sql", "0002_agent.sql"])
		db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
	const stmt = (sql, args = []) => ({
		bind: (...a) => stmt(sql, a),
		first: async () => db.prepare(sql).get(...args) ?? null,
		run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
	});
	return { prepare: (sql) => stmt(sql), raw: db };
}
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = () => {
	const e = {
		DB: d1(), GITHUB_REPO: "o/r", GITHUB_WEBHOOK_SECRET: "hook", GITHUB_APP_ID: "123",
		GITHUB_APP_PRIVATE_KEY: keys.privateKey.export({ type: "pkcs8", format: "pem" }),
	};
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	return e;
};

const URL_PR = "https://github.com/o/r/pull/7";
const payload = (over = {}) => ({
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
const post = (e, p, { delivery = "d1", sig } = {}) => {
	const body = JSON.stringify(p);
	return relay.fetch(new Request("https://x/github", {
		method: "POST", body,
		headers: {
			"x-hub-signature-256": sig ?? `sha256=${createHmac("sha256", "hook").update(body).digest("hex")}`,
			"x-github-event": "pull_request_review", "x-github-delivery": delivery,
		},
	}), e);
};
const stateComment = (state) => ({ id: 1, body: writeState(state) });

/** Mocks GitHub: issues = {n: {state, comments}}; returns the recorded calls. */
function mockGithub(t, { issues = {}, open = null, reviewComments = [], dispatchStatus = 204 } = {}) {
	const calls = [];
	t.mock.method(globalThis, "fetch", async (url, init = {}) => {
		const u = String(url);
		calls.push({ u, body: init.body && JSON.parse(init.body) });
		if (u.includes("/access_tokens")) return Response.json({ token: "ghs" }, { status: 201 });
		if (u.endsWith("/dispatches")) return new Response(null, { status: dispatchStatus });
		if (u.includes("/reviews/55/comments")) return Response.json(reviewComments);
		let m = /\/repos\/o\/r\/issues\/(\d+)\/comments/.exec(u);
		if (m) return Response.json(issues[m[1]]?.comments ?? []);
		m = /\/repos\/o\/r\/issues\/(\d+)$/.exec(u);
		if (m) return issues[m[1]] ? Response.json({ number: Number(m[1]), state: issues[m[1]].state ?? "open" }) : new Response("{}", { status: 404 });
		if (u.includes("/repos/o/r/issues?")) return Response.json(open ?? Object.entries(issues).map(([n, i]) => ({ number: Number(n), state: i.state ?? "open" })));
		throw new Error(`unexpected ${u}`);
	});
	return calls;
}
const dispatches = (calls) => calls.filter((c) => c.u.endsWith("/dispatches"));
const task = (extra = {}) => ({ outputs: { implement: { pr: URL_PR } }, thread: [], ...extra });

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
	assert.deepEqual(dispatches(calls)[0].body, {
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
	assert.equal(dispatches(calls)[0].body.client_payload.issue, 5);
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
	assert.equal(dispatches(calls)[0].body.client_payload.issue, 8);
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
	assert.equal(e.DB.raw.prepare("select count(*) n from events where delivery_id = 'd2'").get().n, 0);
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
