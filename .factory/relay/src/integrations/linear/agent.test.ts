import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { verifyLinear } from "./agent.ts";
import { saveWorkspace } from "./config.ts";
import { decrypt } from "../../crypto.ts";
import relay from "../../index.ts";
import { d1, fakeCtx, mockFetch, sentJson } from "../../testing.ts";
import type { TestEnv } from "../../testing.ts";
import { systemAccess } from "../../data/access.ts";
import { runWatchdog } from "../../watchdog.ts";

// Hosted mode has no personal token: the App's key mints one per dispatch.
function appEnv() {
	const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	return { GITHUB_APP_ID: "123", GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
}

const SECRET = "whsec";
const sign = (body: string) => createHmac("sha256", SECRET).update(body).digest("hex");
const baseEnv = (): TestEnv => ({
	DB: d1(),
	TOKEN_ENCRYPTION_KEY: "k",
	LINEAR_CLIENT_ID: "lid",
	LINEAR_AGENT_WEBHOOK_SECRET: SECRET,
	GITHUB_REPO: "o/r",
	...appEnv(),
});

/** The fields of a sent body these tests read: GraphQL calls and dispatches. */
interface SentBody {
	query?: string;
	variables?: { id?: string; s?: string; i?: { content?: { type: string; body: string } } };
	event_type?: string;
	client_payload?: { issue?: number; kind?: string; origin?: { issue?: number; session?: string }; text?: string };
}
interface Call {
	url: string;
	body?: SentBody | undefined;
}

/** What setup's fake Linear answers; a test can change it before posting. */
interface Fake {
	// The issue's team and project, as Linear reports them.
	issue: { team: { id: string }; project: { id: string } | null };
	// The issue's workflow state and its team's started states.
	start: ReturnType<typeof startState>;
	updateFails?: boolean;
}
let fake: Fake;

async function setup(t: TestContext) {
	const env = baseEnv();
	env.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	await saveWorkspace(env, "org1", "app-user", { access_token: "lin_tok", refresh_token: "r" });
	env.DB.raw.exec("INSERT INTO links VALUES ('org1', 'team1', '', 'o/r')");
	const calls: Call[] = [];
	fake = { issue: { team: { id: "team1" }, project: null }, start: startState("backlog") };
	mockFetch(t, async (url, init) => {
		const body = sentJson<SentBody | undefined>(init);
		calls.push({ url, body });
		if (url.endsWith("/graphql")) {
			const q = body?.query ?? "";
			if (q.includes("team{id}")) return Response.json({ data: { issue: fake.issue } });
			if (q.includes("team{states")) return Response.json({ data: { issue: fake.start } });
			if (q.includes("issueUpdate")) {
				if (fake.updateFails) return Response.json({ errors: [{ message: "boom" }] });
				return Response.json({ data: { issueUpdate: { success: true } } });
			}
			if (q.includes("attachments")) return Response.json({ data: { issue: { attachments: { nodes: [{ url: "https://github.com/o/r/issues/7" }] } } } });
			return Response.json({ data: { agentActivityCreate: { success: true } } });
		}
		if (url.endsWith("/issues")) return Response.json({ number: 8, html_url: "https://github.com/o/proj/issues/8" }, { status: 201 });
		if (url.includes("/access_tokens")) return Response.json({ token: "ghs_inst" }, { status: 201 });
		return new Response(null, { status: 204 });
	});
	return { env, calls };
}

const startState = (type: string) => ({
	state: { type },
	team: { states: { nodes: [{ id: "st-review", position: 3 }, { id: "st-progress", position: 2 }] } },
});
const updates = (calls: Call[]) => calls.filter((c) => c.body?.query?.includes("issueUpdate")).map((c) => c.body?.variables);

const event = (over: Record<string, unknown> = {}, session: Record<string, unknown> = {}) => ({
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

const request = (payload: unknown, delivery: string, sig?: string) => {
	const body = JSON.stringify(payload);
	return new Request("https://relay.test/linear-agent", {
		method: "POST",
		headers: { "linear-signature": sig ?? sign(body), "linear-delivery": delivery },
		body,
	});
};

/**
 * Posts a webhook and waits for the work the relay does after answering. Returns that work's
 * outcome, or the answer itself when there was no work after it (a refusal, a duplicate).
 */
const post = async (env: TestEnv, payload: unknown, { delivery = "d1", sig }: { delivery?: string; sig?: string } = {}) => {
	const ctx = fakeCtx();
	const answer = await relay.fetch(request(payload, delivery, sig), env, ctx);
	const outcome = (await ctx.settled()).find((v) => v instanceof Response); // the work's answer, among the log inserts
	return outcome instanceof Response ? outcome : answer;
};
const dispatches = (calls: Call[]) => calls.filter((c) => c.url.includes("/dispatches"));
const activities = (calls: Call[]) => calls.flatMap((c) => c.body?.variables?.i?.content ?? []);

test("verifyLinear checks the HMAC and the timestamp", () => {
	const now = 1_800_000_000_000;
	const body = JSON.stringify({ type: "Comment", webhookTimestamp: now });
	const sig = createHmac("sha256", "s3cret").update(body).digest("hex");
	assert.equal(verifyLinear("s3cret", sig, body, now + 1000), true);
	assert.equal(verifyLinear("wrong", sig, body, now), false);
	assert.equal(verifyLinear("s3cret", sig, body, now + 120_000), false);
	assert.equal(verifyLinear("s3cret", null, body, now), false);
});

test("bad signature gets 401 and no side effects", async (t) => {
	const { env, calls } = await setup(t);
	const r = await post(env, event(), { sig: "nope" });
	assert.equal(r.status, 401);
	assert.equal(calls.length, 0);
	assert.equal(env.DB.raw.prepare("select count(*) n from events").get()?.n, 0);
});

test("a created event posts the first activity and dispatches once", async (t) => {
	const { env, calls } = await setup(t);
	assert.equal((await post(env, event())).status, 202);
	assert.deepEqual(activities(calls)[0], { type: "thought", body: "Feanor is on it." });
	const d = dispatches(calls);
	assert.equal(d.length, 1);
	assert.equal(d[0]?.body?.event_type, "factory-event");
	assert.equal(d[0]?.body?.client_payload?.issue, 7);
	assert.equal(d[0]?.body?.client_payload?.origin?.session, "sess1");
	// The first activity goes out before the dispatch.
	assert.ok(calls.findIndex((c) => c.body?.variables?.i?.content) < calls.findIndex((c) => c.url.includes("/dispatches")));
	// A repeated delivery id does nothing.
	const before = calls.length;
	assert.equal(await (await post(env, event())).text(), "duplicate");
	assert.equal(calls.length, before);
});

test("Linear is answered before the work runs, so its timeout can't cancel it", async (t) => {
	const { env, calls } = await setup(t);
	// Hold GitHub's token call, as a slow GitHub would.
	let release = () => {};
	const held = new Promise<void>((r) => (release = r));
	const inner = globalThis.fetch;
	mockFetch(t, async (url, init) => {
		if (url.includes("/access_tokens")) await held;
		return inner(url, init);
	});
	const ctx = fakeCtx();
	const answer = await relay.fetch(request(event(), "d1"), env, ctx);
	assert.equal(answer.status, 202);
	assert.equal(await answer.text(), "accepted");
	assert.equal(dispatches(calls).length, 0);
	release();
	const outcome = (await ctx.settled()).find((v) => v instanceof Response); // the work's answer, among the log inserts
	assert.ok(outcome instanceof Response && (await outcome.text()) === "dispatched");
	assert.equal(dispatches(calls).length, 1);
	assert.equal(env.DB.raw.prepare("select done from events").get()?.done, 1);
});

test("the tracking issue, its reopen and the dispatch share one installation token", async (t) => {
	const { env, calls } = await setup(t);
	// No attachment, so the tracking issue is created too.
	const inner = globalThis.fetch;
	mockFetch(t, async (url, init) =>
		url.endsWith("/graphql") && (sentJson<SentBody>(init).query ?? "").includes("attachments{nodes")
			? Response.json({ data: { issue: { attachments: { nodes: [] } } } })
			: inner(url, init));
	await post(env, event());
	assert.equal(dispatches(calls)[0]?.body?.client_payload?.issue, 8);
	assert.equal(calls.filter((c) => c.url.includes("/access_tokens")).length, 1);
});

test("a delivery whose work died is taken again by Linear's retry", async (t) => {
	const { env, calls } = await setup(t);
	// Claimed a minute ago and never finished: the Worker was stopped mid-work.
	env.DB.raw.exec("INSERT INTO events (delivery_id, received_at, done) VALUES ('d1', datetime('now', '-60 seconds'), 0)");
	assert.equal(await (await post(env, event())).text(), "dispatched");
	assert.equal(dispatches(calls).length, 1);
	assert.equal(env.DB.raw.prepare("select done from events").get()?.done, 1);
});

test("a delivery still being worked on is a duplicate", async (t) => {
	const { env, calls } = await setup(t);
	env.DB.raw.exec("INSERT INTO events (delivery_id, done) VALUES ('d1', 0)");
	assert.equal(await (await post(env, event())).text(), "duplicate");
	assert.equal(calls.length, 0);
});

test("the session is stored under the lowercase repository name the runner looks up", async (t) => {
	const { env } = await setup(t);
	env.DB.raw.exec("UPDATE links SET repo = 'O/R'");
	assert.equal((await post(env, event())).status, 202);
	assert.equal(env.DB.raw.prepare("select repo from sessions").get()?.repo, "o/r");
});

test("a session goes to its team's linked repository, not GITHUB_REPO", async (t) => {
	const { env, calls } = await setup(t);
	env.GITHUB_REPO = "other/repo";
	env.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/proj')");
	env.DB.raw.exec("INSERT INTO links VALUES ('org1', 'team1', 'proj1', 'o/proj')");
	// A project link wins over the team's.
	fake.issue = { team: { id: "team1" }, project: { id: "proj1" } };
	assert.equal((await post(env, event())).status, 202);
	assert.match(dispatches(calls)[0]?.url ?? "", /repos\/o\/proj\/dispatches/);
	assert.equal(dispatches(calls)[0]?.body?.client_payload?.issue, 8);
	// Another project in the team falls back to the team's link.
	fake.issue = { team: { id: "team1" }, project: { id: "proj2" } };
	assert.equal((await post(env, event({}, { id: "sess2", issue: { id: "iss2", identifier: "JOP-2", title: "T", url: "u" } }), { delivery: "d2" })).status, 202);
	assert.match(dispatches(calls)[1]?.url ?? "", /repos\/o\/r\/dispatches/);
});

test("an unlinked team gets an answer, and nothing is dispatched or created", async (t) => {
	const { env, calls } = await setup(t);
	fake.issue = { team: { id: "team2" }, project: null };
	const r = await post(env, event());
	assert.equal(await r.text(), "not linked");
	assert.equal(dispatches(calls).length, 0);
	assert.ok(!calls.some((c) => c.url.endsWith("/issues")));
	assert.match(activities(calls).at(-1)?.body ?? "", /isn't linked to a repository.*https:\/\/relay\.test\/add\)/);
	assert.equal(env.DB.raw.prepare("select count(*) n from sessions").get()?.n, 0);
});

test("a task whose repository was disconnected isn't picked up from Linear: it is answered with where it is", async (t) => {
	const { env, calls } = await setup(t);
	assert.equal((await post(env, event())).status, 202);
	assert.equal(env.DB.raw.prepare("SELECT account FROM task_origins").get()?.account, "org1");
	// Even when the team is now connected to another repository: the task stays in the one it started in.
	for (const [n, change] of ["DELETE FROM links", "INSERT INTO links VALUES ('org1', 'team1', '', 'o/new')"].entries()) {
		env.DB.raw.exec(change);
		const r = await post(env, event({ action: "prompted", agentActivity: { content: { body: "go on" }, user: { id: "user1", name: "Ann" } } }), { delivery: `later${n}` });
		assert.equal(await r.text(), "not linked", change);
		assert.match(activities(calls).at(-1)?.body ?? "", /no longer connected to o\/r.*https:\/\/relay\.test\/r\/o\/r\/tasks\/7\)/);
	}
	assert.equal(dispatches(calls).length, 1, "only the first request");
});

test("a prompted reply is forwarded with its text", async (t) => {
	const { env, calls } = await setup(t);
	const p = event({ action: "prompted", agentActivity: { content: { body: "yes, ship it" }, user: { id: "user1", name: "Ann" } } });
	await post(env, p);
	assert.equal(dispatches(calls)[0]?.body?.client_payload?.text, "yes, ship it");
	assert.equal(dispatches(calls)[0]?.body?.client_payload?.kind, "replied");
});

test("Stop cancels the issue's runs, sends a stop and starts nothing", async (t) => {
	const { env, calls } = await setup(t);
	await post(env, event(), { delivery: "c1" }); // creates the session row (tracking issue 7)
	calls.length = 0;
	const real = globalThis.fetch;
	mockFetch(t, async (url, init) => {
		if (url.includes("/actions/runs?")) {
			calls.push({ url });
			return Response.json({ workflow_runs: [
				{ id: 60, status: "in_progress", name: "factory #7 linear-agent" },
				{ id: 61, status: "in_progress", name: "factory #7 console-stop" },
				{ id: 64, status: "in_progress", name: "factory #- factory-event" },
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
	assert.equal(sent[0]?.body?.client_payload?.kind, "stop");
	assert.equal(sent[0]?.body?.client_payload?.origin?.issue, 7);
	assert.equal(sent[0]?.body?.client_payload?.issue, undefined, "its run must not be named after the task");
	assert.deepEqual(calls.filter((c) => c.url.endsWith("/cancel")).map((c) => new URL(c.url).pathname), ["/repos/o/r/actions/runs/60/cancel"]);
	assert.match(activities(calls).at(-1)?.body ?? "", /^Stopped/);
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
	mockFetch(t, async (url, init) =>
		url.includes("/dispatches") ? new Response("no", { status: 500 }) : real(url, init));
	assert.equal((await post(env, event())).status, 502);
	assert.equal(activities(calls).at(-1)?.type, "error");
	assert.equal(env.DB.raw.prepare("select count(*) n from events").get()?.n, 0);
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

const finished = (type: string, over: Record<string, unknown> = {}) => ({
	type: "Issue",
	action: "update",
	organizationId: "org1",
	webhookTimestamp: Date.now(),
	data: { id: "iss1", identifier: "JOP-1", state: { type } },
	updatedFrom: { stateId: "old" },
	...over,
});

// Mocks GitHub's tracking issue 7 on top of setup's fetch; returns the writes made to it.
function trackingMock(t: TestContext, state = "open") {
	const inner = globalThis.fetch;
	const writes: { patch?: unknown; comment?: string }[] = [];
	mockFetch(t, async (url, init) => {
		if (url.endsWith("/repos/o/r/issues/7")) {
			if (init.method === "PATCH") writes.push({ patch: sentJson(init) });
			return Response.json({ state });
		}
		if (url.endsWith("/repos/o/r/issues/7/comments")) {
			writes.push({ comment: sentJson<{ body: string }>(init).body });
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
	assert.match(writes[0]?.comment ?? "", /JOP-1 is done in Linear/);
	assert.deepEqual(writes[1]?.patch, { state: "closed", state_reason: "completed" });
	assert.equal(dispatches(calls).length, 0);
});

test("Canceled closes the tracking issue as not planned", async (t) => {
	const { env } = await setup(t);
	const writes = trackingMock(t);
	await post(env, finished("canceled"));
	assert.deepEqual(writes.at(-1)?.patch, { state: "closed", state_reason: "not_planned" });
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
	mockFetch(t, async (url, init) =>
		url.endsWith("/graphql") && (sentJson<SentBody>(init).query ?? "").includes("attachments")
			? Response.json({ data: { issue: { attachments: { nodes: [] } } } })
			: inner(url, init));
	assert.equal(await (await post(env, finished("completed"))).text(), "ignored: no tracking issue");
});

test("a Linear issue in an unlinked team is ignored", async (t) => {
	const { env } = await setup(t);
	fake.issue = { team: { id: "other" }, project: null };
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
	mockFetch(t, async (url, init) =>
		url.endsWith("/repos/o/r/issues/7") ? new Response(null, { status: 500 }) : inner(url, init));
	assert.equal((await post(env, finished("completed"))).status, 502);
	assert.equal(env.DB.raw.prepare("select count(*) n from events").get()?.n, 0);
});

test("tokens are stored encrypted", async (t) => {
	const { env } = await setup(t);
	const row = env.DB.raw.prepare("select * from workspaces").get();
	assert.notEqual(row?.app_token_enc, "lin_tok");
	assert.equal(await decrypt("k", String(row?.app_token_enc)), "lin_tok");
});

test("install redirects to Linear with actor=app", async () => {
	const r = await relay.fetch(new Request("https://relay.test/install/linear"), { ...baseEnv(), LINEAR_CLIENT_ID: "cid" });
	const u = new URL(r.headers.get("location") ?? "");
	assert.equal(u.searchParams.get("actor"), "app");
	assert.match(u.searchParams.get("scope") ?? "", /app:mentionable/);
});

test("a Backlog issue moves to the team's first started state before the dispatch", async (t) => {
	const { env, calls } = await setup(t);
	assert.equal((await post(env, event())).status, 202);
	assert.deepEqual(updates(calls), [{ id: "iss1", s: "st-progress" }]);
	assert.ok(calls.findIndex((c) => c.body?.query?.includes("issueUpdate")) < calls.findIndex((c) => c.url.includes("/dispatches")));
});

test("an Unstarted issue moves too", async (t) => {
	const { env, calls } = await setup(t);
	fake.start = startState("unstarted");
	await post(env, event());
	assert.equal(updates(calls).length, 1);
});

for (const type of ["started", "completed", "canceled"]) {
	test(`a ${type} issue is not moved`, async (t) => {
		const { env, calls } = await setup(t);
		fake.start = startState(type);
		assert.equal((await post(env, event())).status, 202);
		assert.equal(updates(calls).length, 0);
		assert.equal(dispatches(calls).length, 1);
	});
}

test("an issue from an unlinked team is not moved", async (t) => {
	const { env, calls } = await setup(t);
	fake.issue = { team: { id: "team2" }, project: null };
	await post(env, event());
	assert.equal(updates(calls).length, 0);
});

test("a failed move is logged and the run still dispatches", async (t) => {
	const { env, calls } = await setup(t);
	fake.updateFails = true;
	assert.equal((await post(env, event())).status, 202);
	assert.equal(dispatches(calls).length, 1);
});

// ---------- activity rows ----------

const activityRows = (env: TestEnv) =>
	env.DB.raw.prepare("SELECT kind, outcome, source, integration, account, external_ref, external_session, repo, issue, delivery_id, message, data FROM activity ORDER BY id").all();

test("a session writes webhook.received and dispatch.sent with the task's IDs, and never the prompt or issue text", async (t) => {
	const { env } = await setup(t);
	const issue = { id: "iss1", identifier: "JOP-1", title: "SECRET TITLE", url: "https://linear.app/x", description: "SECRET DESCRIPTION" };
	await post(env, event({}, { issue, comment: { body: "SECRET PROMPT" } }));
	const rows = activityRows(env);
	assert.deepEqual(rows.map((r) => r.kind), ["webhook.received", "dispatch.sent"]);
	for (const r of rows) {
		assert.equal(r.source, "linear");
		assert.equal(r.integration, "linear");
		assert.equal(r.account, "org1");
		assert.equal(r.external_ref, "JOP-1");
		assert.equal(r.external_session, "sess1");
		assert.equal(r.delivery_id, "d1");
	}
	assert.equal(rows[1]?.repo, "o/r");
	assert.equal(rows[1]?.issue, 7);
	assert.deepEqual(JSON.parse(String(rows[0]?.data)), { event: "AgentSessionEvent", action: "created" });
	assert.ok(!/SECRET/.test(JSON.stringify(rows)), JSON.stringify(rows));
});

test("a bad signature and an unlinked team write their rows; a guest and a duplicate write none", async (t) => {
	const { env } = await setup(t);
	await post(env, event(), { sig: "nope" });
	await post(env, event({}, { creator: { id: "g", name: "Guest", guest: true } }), { delivery: "g1" });
	await post(env, event(), { delivery: "d2" });
	await post(env, event(), { delivery: "d2" });
	env.DB.raw.exec("DELETE FROM links");
	env.DB.raw.exec("DELETE FROM sessions");
	await post(env, event(), { delivery: "d3" });
	const rows = activityRows(env).map((r) => `${r.kind}:${r.delivery_id ?? "-"}:${r.data ? JSON.parse(String(r.data)).reason ?? "" : ""}`);
	assert.deepEqual(rows, [
		"webhook.rejected:-:bad signature",
		"webhook.received:d2:",
		"dispatch.sent:d2:",
		"webhook.received:d3:",
		"webhook.ignored:d3:team not linked",
	]);
});

const levels = (env: TestEnv) =>
	env.DB.raw.prepare("SELECT kind, level, data FROM activity WHERE message NOT LIKE 'Finished%' ORDER BY id").all().map((r) => `${r.kind}:${r.level}:${JSON.parse(String(r.data ?? "{}")).reason ?? ""}`);

test("an ignored webhook's two rows are debug: dropped by default, kept with LOG_DEBUG", async (t) => {
	const ignored: [string, unknown, string][] = [
		["guest", event({}, { creator: { id: "g", name: "Guest", guest: true } }), "guest"],
		["own", event({}, { creator: { id: "app-user", name: "Feanor" } }), "own"],
		["other", event({ action: "removed" }), "not created or prompted"],
		["started", finished("started"), "not an agent session event"],
		["closed", finished("completed"), "already closed"],
	];
	for (const debug of [false, true]) {
		const { env } = await setup(t);
		if (debug) env.LOG_DEBUG = "1";
		trackingMock(t, "closed");
		for (const [delivery, payload, reason] of ignored) {
			env.DB.raw.exec("DELETE FROM activity");
			await post(env, payload, { delivery });
			assert.deepEqual(levels(env), debug ? ["webhook.received:debug:", `webhook.ignored:debug:${reason}`] : [], delivery);
		}
	}
});

test("a webhook with work to do keeps its info row, written before the work", async (t) => {
	const { env } = await setup(t);
	const writes = trackingMock(t);
	await post(env, finished("completed"));
	assert.equal(writes.length, 2);
	assert.deepEqual(levels(env), ["webhook.received:info:"]);
	// A lookup that fails is a request that failed, not an ignored one.
	env.DB.raw.exec("DELETE FROM activity");
	mockFetch(t, async () => new Response("{}", { status: 500 }));
	await post(env, finished("completed"), { delivery: "d2" });
	assert.deepEqual(levels(env), ["webhook.received:info:", "error:error:"]);
	// An unlinked team is still a warning, on a request that was received.
	const other = await setup(t);
	other.env.DB.raw.exec("DELETE FROM links");
	await post(other.env, event());
	assert.deepEqual(levels(other.env), ["webhook.received:info:", "webhook.ignored:warn:team not linked"]);
});

test("the watchdog doesn't read an ignored webhook as an unanswered request, with or without debug rows", async (t) => {
	for (const debug of [false, true]) {
		const { env } = await setup(t);
		if (debug) env.LOG_DEBUG = "1";
		await post(env, event({}, { creator: { id: "g", name: "Guest", guest: true } }));
		const r = await runWatchdog(env, systemAccess("test"), fakeCtx(), { now: Date.now() + 3 * 60_000, registry: new Map(), runConclusion: async () => "success" });
		assert.equal(r.flagged, 0);
	}
});
