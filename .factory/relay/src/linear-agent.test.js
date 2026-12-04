import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { saveWorkspace } from "./config.js";
import { decrypt } from "./crypto.js";
import relay from "./index.js";

// A D1-shaped wrapper over node:sqlite.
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

// Hosted mode has no personal token: the App's key mints one per dispatch.
function appEnv() {
	const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	return { GITHUB_APP_ID: "123", GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }) };
}

const SECRET = "whsec";
const sign = (body) => createHmac("sha256", SECRET).update(body).digest("hex");
const baseEnv = () => ({
	DB: d1(),
	TOKEN_ENCRYPTION_KEY: "k",
	LINEAR_AGENT_WEBHOOK_SECRET: SECRET,
	GITHUB_REPO: "o/r",
	...appEnv(),
});

async function setup(t) {
	const env = baseEnv();
	env.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	await saveWorkspace(env, "org1", "app-user", { access_token: "lin_tok", refresh_token: "r" });
	env.DB.raw.exec("INSERT INTO links VALUES ('org1', 'team1', '', 'o/r')");
	const calls = [];
	// The issue's team and project, as Linear reports them; a test can change them.
	t.issue = { team: { id: "team1" }, project: null };
	// The issue's workflow state and its team's started states.
	t.start = startState("backlog");
	t.mock.method(globalThis, "fetch", async (url, init) => {
		const body = init?.body ? JSON.parse(init.body) : undefined;
		calls.push({ url: String(url), body });
		if (String(url).endsWith("/graphql")) {
			const q = body.query;
			if (q.includes("team{id}")) return Response.json({ data: { issue: t.issue } });
			if (q.includes("team{states")) return Response.json({ data: { issue: t.start } });
			if (q.includes("issueUpdate")) {
				if (t.updateFails) return Response.json({ errors: [{ message: "boom" }] });
				return Response.json({ data: { issueUpdate: { success: true } } });
			}
			if (q.includes("attachments")) return Response.json({ data: { issue: { attachments: { nodes: [{ url: "https://github.com/o/r/issues/7" }] } } } });
			return Response.json({ data: { agentActivityCreate: { success: true } } });
		}
		if (String(url).endsWith("/issues")) return Response.json({ number: 8, html_url: "https://github.com/o/proj/issues/8" }, { status: 201 });
		if (String(url).includes("/access_tokens")) return Response.json({ token: "ghs_inst" }, { status: 201 });
		return new Response(null, { status: 204 });
	});
	return { env, calls };
}

const startState = (type) => ({
	state: { type },
	team: { states: { nodes: [{ id: "st-review", position: 3 }, { id: "st-progress", position: 2 }] } },
});
const updates = (calls) => calls.filter((c) => c.body?.query?.includes("issueUpdate")).map((c) => c.body.variables);

const event = (over = {}, session = {}) => ({
	type: "AgentSessionEvent",
	action: "created",
	organizationId: "org1",
	webhookTimestamp: Date.now(),
	agentSession: {
		id: "sess1",
		issue: { id: "iss1", identifier: "JOP-1", title: "T", url: "https://linear.app/x", description: "D" },
		creator: { id: "user1", name: "Ann" },
		...session,
	},
	...over,
});

const post = (env, payload, { delivery = "d1", sig } = {}) => {
	const body = JSON.stringify(payload);
	return relay.fetch(
		new Request("https://relay.test/linear-agent", {
			method: "POST",
			headers: { "linear-signature": sig ?? sign(body), "linear-delivery": delivery },
			body,
		}),
		env,
	);
};
const dispatches = (calls) => calls.filter((c) => c.url.includes("/dispatches"));
const activities = (calls) => calls.filter((c) => c.body?.variables?.i?.content).map((c) => c.body.variables.i.content);

test("bad signature gets 401 and no side effects", async (t) => {
	const { env, calls } = await setup(t);
	const r = await post(env, event(), { sig: "nope" });
	assert.equal(r.status, 401);
	assert.equal(calls.length, 0);
	assert.equal(env.DB.raw.prepare("select count(*) n from events").get().n, 0);
});

test("a created event posts the first activity and dispatches once", async (t) => {
	const { env, calls } = await setup(t);
	assert.equal((await post(env, event())).status, 202);
	assert.deepEqual(activities(calls)[0], { type: "thought", body: "Feanor is on it." });
	const d = dispatches(calls);
	assert.equal(d.length, 1);
	assert.equal(d[0].body.event_type, "linear-agent");
	assert.equal(d[0].body.client_payload.issue, 7);
	assert.equal(d[0].body.client_payload.session, "sess1");
	// The first activity goes out before the dispatch.
	assert.ok(calls.findIndex((c) => c.body?.variables?.i?.content) < calls.findIndex((c) => c.url.includes("/dispatches")));
	// A repeated delivery id does nothing.
	const before = calls.length;
	assert.equal(await (await post(env, event())).text(), "duplicate");
	assert.equal(calls.length, before);
});

test("the session is stored under the lowercase repository name the runner looks up", async (t) => {
	const { env } = await setup(t);
	env.DB.raw.exec("UPDATE links SET repo = 'O/R'");
	assert.equal((await post(env, event())).status, 202);
	assert.equal(env.DB.raw.prepare("select repo from sessions").get().repo, "o/r");
});

test("a session goes to its team's linked repository, not GITHUB_REPO", async (t) => {
	const { env, calls } = await setup(t);
	env.GITHUB_REPO = "other/repo";
	env.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/proj')");
	env.DB.raw.exec("INSERT INTO links VALUES ('org1', 'team1', 'proj1', 'o/proj')");
	// A project link wins over the team's.
	t.issue = { team: { id: "team1" }, project: { id: "proj1" } };
	assert.equal((await post(env, event())).status, 202);
	assert.match(dispatches(calls)[0].url, /repos\/o\/proj\/dispatches/);
	assert.equal(dispatches(calls)[0].body.client_payload.issue, 8);
	// Another project in the team falls back to the team's link.
	t.issue = { team: { id: "team1" }, project: { id: "proj2" } };
	assert.equal((await post(env, event({}, { id: "sess2", issue: { id: "iss2", identifier: "JOP-2", title: "T", url: "u" } }), { delivery: "d2" })).status, 202);
	assert.match(dispatches(calls)[1].url, /repos\/o\/r\/dispatches/);
});

test("an unlinked team gets an answer, and nothing is dispatched or created", async (t) => {
	const { env, calls } = await setup(t);
	t.issue = { team: { id: "team2" }, project: null };
	const r = await post(env, event());
	assert.equal(await r.text(), "not linked");
	assert.equal(dispatches(calls).length, 0);
	assert.ok(!calls.some((c) => c.url.endsWith("/issues")));
	assert.match(activities(calls).at(-1).body, /isn't linked to a repository.*\/setup/);
	assert.equal(env.DB.raw.prepare("select count(*) n from sessions").get().n, 0);
});

test("a prompted reply is forwarded with its text", async (t) => {
	const { env, calls } = await setup(t);
	const p = event({ action: "prompted", agentActivity: { content: { body: "yes, ship it" }, user: { id: "user1", name: "Ann" } } });
	await post(env, p);
	assert.equal(dispatches(calls)[0].body.client_payload.reply, "yes, ship it");
	assert.equal(dispatches(calls)[0].body.client_payload.action, "prompted");
});

test("Stop cancels the issue's runs, sends console-stop and starts nothing", async (t) => {
	const { env, calls } = await setup(t);
	await post(env, event(), { delivery: "c1" }); // creates the session row (tracking issue 7)
	calls.length = 0;
	const real = globalThis.fetch;
	t.mock.method(globalThis, "fetch", async (url, init) => {
		if (String(url).includes("/actions/workflows/")) {
			calls.push({ url: String(url) });
			return Response.json({ workflow_runs: [
				{ id: 60, status: "in_progress", name: "factory #7 linear-agent" },
				{ id: 61, status: "in_progress", name: "factory #7 console-stop" },
				{ id: 62, status: "in_progress", name: "factory #9 linear-agent" },
				{ id: 63, status: "completed", name: "factory #7 linear-agent" },
			] });
		}
		return real(url, init);
	});
	const p = event({ action: "prompted", agentActivity: { id: "a1", signal: "stop", content: { type: "prompt", body: "stop" }, user: { id: "user1", name: "Ann" } } });
	assert.equal(await (await post(env, p, { delivery: "s1" })).text(), "stopped");
	const sent = dispatches(calls);
	assert.equal(sent.length, 1);
	assert.equal(sent[0].body.event_type, "console-stop");
	assert.equal(sent[0].body.client_payload.issue, 7);
	assert.deepEqual(calls.filter((c) => c.url.endsWith("/cancel")).map((c) => new URL(c.url).pathname), ["/repos/o/r/actions/runs/60/cancel"]);
	assert.match(activities(calls).at(-1).body, /^Stopped/);
	assert.ok(!activities(calls).some((a) => a.body === "Got your reply."));
});

test("guests and Feanor's own activities are ignored", async (t) => {
	const { env, calls } = await setup(t);
	const guest = await post(env, event({}, { creator: { id: "g", guest: true } }), { delivery: "g1" });
	assert.match(await guest.text(), /guest/);
	const own = await post(
		env,
		event({ action: "prompted", agentActivity: { content: { body: "x" }, user: { id: "app-user" } } }),
		{ delivery: "o1" },
	);
	assert.match(await own.text(), /own/);
	assert.equal(calls.length, 0);
});

test("a failed dispatch posts an error activity and lets the retry through", async (t) => {
	const { env, calls } = await setup(t);
	const real = globalThis.fetch;
	t.mock.method(globalThis, "fetch", async (url, init) =>
		String(url).includes("/dispatches") ? new Response("no", { status: 500 }) : real(url, init));
	assert.equal((await post(env, event())).status, 502);
	assert.equal(activities(calls).at(-1).type, "error");
	assert.equal(env.DB.raw.prepare("select count(*) n from events").get().n, 0);
});

test("unknown workspaces are ignored", async (t) => {
	const { env } = await setup(t);
	assert.equal((await post(env, event({ organizationId: "other" }))).status, 202);
});

test("comment and issue events no longer dispatch anything", async (t) => {
	const { env, calls } = await setup(t);
	await post(env, { type: "Comment", action: "create", organizationId: "org1", webhookTimestamp: Date.now(), data: { body: "@feanor hi" } }, { delivery: "c1" });
	assert.equal(dispatches(calls).length, 0);
	await post(env, { type: "Issue", action: "update", organizationId: "org1", webhookTimestamp: Date.now(), data: { labels: [{ name: "factory" }] } }, { delivery: "i1" });
	assert.equal(dispatches(calls).length, 0);
});

const finished = (type, over = {}) => ({
	type: "Issue",
	action: "update",
	organizationId: "org1",
	webhookTimestamp: Date.now(),
	data: { id: "iss1", identifier: "JOP-1", state: { type } },
	updatedFrom: { stateId: "old" },
	...over,
});

// Mocks GitHub's tracking issue 7 on top of setup's fetch; returns the writes made to it.
function trackingMock(t, state = "open") {
	const inner = globalThis.fetch;
	const writes = [];
	t.mock.method(globalThis, "fetch", async (url, init) => {
		if (String(url).endsWith("/repos/o/r/issues/7")) {
			if (init?.method === "PATCH") writes.push({ patch: JSON.parse(init.body) });
			return Response.json({ state });
		}
		if (String(url).endsWith("/repos/o/r/issues/7/comments")) {
			writes.push({ comment: JSON.parse(init.body).body });
			return Response.json({}, { status: 201 });
		}
		return inner(url, init);
	});
	return writes;
}

test("Done closes the tracking issue as completed with a comment", async (t) => {
	const { env, calls } = await setup(t);
	const writes = trackingMock(t);
	assert.equal(await (await post(env, finished("completed"))).text(), "closed");
	assert.match(writes[0].comment, /JOP-1 is done in Linear/);
	assert.deepEqual(writes[1].patch, { state: "closed", state_reason: "completed" });
	assert.equal(dispatches(calls).length, 0);
});

test("Canceled closes the tracking issue as not planned", async (t) => {
	const { env } = await setup(t);
	const writes = trackingMock(t);
	await post(env, finished("canceled"));
	assert.deepEqual(writes.at(-1).patch, { state: "closed", state_reason: "not_planned" });
});

test("the session's repository and tracking issue are used first", async (t) => {
	const { env } = await setup(t);
	env.DB.raw.exec("INSERT INTO sessions (linear_issue_id, repo, tracking_issue, agent_session_id) VALUES ('iss1','o/r',7,'s')");
	const writes = trackingMock(t);
	await post(env, finished("completed"));
	assert.equal(writes.length, 2);
});

test("an already-closed tracking issue is left alone", async (t) => {
	const { env } = await setup(t);
	const writes = trackingMock(t, "closed");
	assert.equal(await (await post(env, finished("completed"))).text(), "ignored: already closed");
	assert.equal(writes.length, 0);
});

test("a Linear issue with no tracking issue is ignored", async (t) => {
	const { env } = await setup(t);
	const inner = globalThis.fetch;
	t.mock.method(globalThis, "fetch", async (url, init) =>
		String(url).endsWith("/graphql") && JSON.parse(init.body).query.includes("attachments")
			? Response.json({ data: { issue: { attachments: { nodes: [] } } } })
			: inner(url, init));
	assert.equal(await (await post(env, finished("completed"))).text(), "ignored: no tracking issue");
});

test("a Linear issue in an unlinked team is ignored", async (t) => {
	const { env } = await setup(t);
	t.issue = { team: { id: "other" }, project: null };
	const writes = trackingMock(t);
	assert.equal(await (await post(env, finished("completed"))).text(), "ignored: no tracking issue");
	assert.equal(writes.length, 0);
});

test("issue updates that don't change to a finished state are ignored", async (t) => {
	const { env } = await setup(t);
	const writes = trackingMock(t);
	await post(env, finished("started"), { delivery: "a" });
	await post(env, finished("completed", { updatedFrom: { title: "x" } }), { delivery: "b" });
	assert.equal(writes.length, 0);
});

test("a failed close lets Linear's retry through", async (t) => {
	const { env } = await setup(t);
	const inner = globalThis.fetch;
	t.mock.method(globalThis, "fetch", async (url, init) =>
		String(url).endsWith("/repos/o/r/issues/7") ? new Response(null, { status: 500 }) : inner(url, init));
	assert.equal((await post(env, finished("completed"))).status, 502);
	assert.equal(env.DB.raw.prepare("select count(*) n from events").get().n, 0);
});

test("tokens are stored encrypted", async (t) => {
	const { env } = await setup(t);
	const row = env.DB.raw.prepare("select * from workspaces").get();
	assert.notEqual(row.app_token_enc, "lin_tok");
	assert.equal(await decrypt("k", row.app_token_enc), "lin_tok");
});

test("install redirects to Linear with actor=app", async () => {
	const r = await relay.fetch(new Request("https://relay.test/install/linear"), { ...baseEnv(), LINEAR_CLIENT_ID: "cid" });
	const u = new URL(r.headers.get("location"));
	assert.equal(u.searchParams.get("actor"), "app");
	assert.match(u.searchParams.get("scope"), /app:mentionable/);
});

test("a Backlog issue moves to the team's first started state before the dispatch", async (t) => {
	const { env, calls } = await setup(t);
	assert.equal((await post(env, event())).status, 202);
	assert.deepEqual(updates(calls), [{ id: "iss1", s: "st-progress" }]);
	assert.ok(calls.findIndex((c) => c.body?.query?.includes("issueUpdate")) < calls.findIndex((c) => c.url.includes("/dispatches")));
});

test("an Unstarted issue moves too", async (t) => {
	const { env, calls } = await setup(t);
	t.start = startState("unstarted");
	await post(env, event());
	assert.equal(updates(calls).length, 1);
});

for (const type of ["started", "completed", "canceled"]) {
	test(`a ${type} issue is not moved`, async (t) => {
		const { env, calls } = await setup(t);
		t.start = startState(type);
		assert.equal((await post(env, event())).status, 202);
		assert.equal(updates(calls).length, 0);
		assert.equal(dispatches(calls).length, 1);
	});
}

test("an issue from an unlinked team is not moved", async (t) => {
	const { env, calls } = await setup(t);
	t.issue = { team: { id: "team2" }, project: null };
	await post(env, event());
	assert.equal(updates(calls).length, 0);
});

test("a failed move is logged and the run still dispatches", async (t) => {
	const { env, calls } = await setup(t);
	t.updateFails = true;
	assert.equal((await post(env, event())).status, 202);
	assert.equal(dispatches(calls).length, 1);
});
