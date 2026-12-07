// Behavior 8 for the relay: a body that fails its schema gets 400 with the error
// text, but only after authentication; an unsigned one still gets 401 and no
// detail. A bad upstream response is logged and keeps the route's own error, and
// a cookie whose signed payload doesn't parse reads as signed out.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { clearCache, handleApi } from "./api.ts";
import { clearVisibleCache, consoleCookie, readConsoleSession } from "./console-auth.ts";
import relay from "./index.ts";
import { readSession } from "./setup.ts";
import { d1, reply, rowsDb, testEnv } from "./testing.ts";
import type { FakeFetch } from "./testing.ts";

const hmacHex = (secret: string, body: string) => createHmac("sha256", secret).update(body).digest("hex");

const github = (body: string, event: string, signature: string) =>
	relay.fetch(
		new Request("https://relay.example/github", {
			method: "POST",
			body,
			headers: { "x-hub-signature-256": signature, "x-github-event": event },
		}),
		{ ...testEnv({ GITHUB_WEBHOOK_SECRET: "hook" }), DB: d1() },
	);

test("/github: a signed body of the wrong shape is 400 naming the path; unsigned is 401 with no detail", async () => {
	const body = JSON.stringify({ action: "created", installation: { id: "9" }, repositories: [] });
	const bad = await github(body, "installation", `sha256=${hmacHex("hook", body)}`);
	assert.equal(bad.status, 400);
	const text = await bad.text();
	assert.match(text, /^GitHub installation webhook: /);
	assert.match(text, /at installation\.id/);

	const unsigned = await github(body, "installation", "sha256=bad");
	assert.equal(unsigned.status, 401);
	assert.equal(await unsigned.text(), "bad signature");
});

test("/github: a submitted review missing what the dispatch needs is 400 naming each path", async () => {
	const repo = { full_name: "o/r" };
	const body = JSON.stringify({
		action: "submitted",
		installation: { id: 9 },
		review: { author_association: "OWNER", user: { type: "User" } },
		pull_request: { state: "open", head: { repo }, base: { repo } },
		repository: repo,
	});
	const r = await github(body, "pull_request_review", `sha256=${hmacHex("hook", body)}`);
	assert.equal(r.status, 400);
	const text = await r.text();
	for (const path of ["review.id", "review.user.login", "pull_request.number", "pull_request.html_url"])
		assert.match(text, new RegExp(`at ${path.replace(".", "\\.")}`), path);
});

test("/linear-agent: a signed body of the wrong shape is 400 naming the path; unsigned is 401", async () => {
	const body = JSON.stringify({ type: "AgentSessionEvent", action: "created", webhookTimestamp: Date.now(), agentSession: { id: 5 } });
	const post = (signature: string) =>
		relay.fetch(
			new Request("https://relay.example/linear-agent", { method: "POST", body, headers: { "linear-signature": signature } }),
			{ ...testEnv({ LINEAR_AGENT_WEBHOOK_SECRET: "whsec" }), DB: d1() },
		);
	const bad = await post(hmacHex("whsec", body));
	assert.equal(bad.status, 400);
	const text = await bad.text();
	assert.match(text, /^Linear webhook: /);
	assert.match(text, /at organizationId/);
	assert.match(text, /at agentSession\.id/);

	const unsigned = await post(hmacHex("wrong", body));
	assert.equal(unsigned.status, 401);
	assert.equal(await unsigned.text(), "bad signature");
});

test("/error-monitor: a signed alert that isn't an object is 400; unsigned is 401", async () => {
	const key = Buffer.from("k3y");
	const secret = `whsec_${key.toString("base64")}`;
	const body = "[1,2]";
	const ts = String(Math.floor(Date.now() / 1000));
	const sig = createHmac("sha256", key).update(`id1.${ts}.${body}`).digest("base64");
	const post = (signature: string) =>
		relay.fetch(
			new Request("https://relay.example/error-monitor", {
				method: "POST",
				body,
				headers: { "webhook-id": "id1", "webhook-timestamp": ts, "webhook-signature": signature },
			}),
			testEnv({ MONITOR_WEBHOOK_SECRET: secret }),
		);
	const bad = await post(`v1,${sig}`);
	assert.equal(bad.status, 400);
	assert.match(await bad.text(), /^error monitor alert: .*expected object/s);
	assert.equal((await post("v1,bad")).status, 401);
});

// ---------- /api ----------

const KEY = "test-key";
const env = testEnv({ TOKEN_ENCRYPTION_KEY: KEY, DB: rowsDb([{ repo: "o/r" }]) });
const auth = async (_env: unknown, repo: string) => ({ repo, token: "tok" });
const api = async (path: string, init: RequestInit, fetchImpl: FakeFetch, signedIn = true) => {
	clearCache();
	clearVisibleCache();
	const cookie = (await consoleCookie(env, { login: "james", id: 1, token: "user-token" })).split(";")[0] ?? "";
	const request = new Request(`https://console.example${path}`, { ...init, headers: signedIn ? { cookie } : {} });
	return handleApi(request, env, async (url, i) => fetchImpl(url, i ?? {}), auth);
};

test("/api: a body of the wrong shape is 400 with the error text; signed out is 401 with none", async () => {
	const calls: string[] = [];
	const fetchImpl: FakeFetch = (url) => {
		calls.push(url);
		return reply({ permissions: { push: true } });
	};
	const bad = await api("/api/repos/o/r/tasks/9/reply", { method: "POST", body: JSON.stringify({ text: 5 }) }, fetchImpl);
	assert.equal(bad.status, 400);
	const { error } = (await bad.json()) as { error: string }; // the API's error body
	assert.match(error, /^request body: .*at text/s);
	assert.ok(!calls.some((u) => u.endsWith("/dispatches")), "nothing dispatched");

	const out = await api("/api/repos/o/r/tasks/9/reply", { method: "POST", body: JSON.stringify({ text: 5 }) }, fetchImpl, false);
	assert.equal(out.status, 401);
	assert.deepEqual(await out.json(), { error: "Sign in with GitHub." });
});

test("/api: a bad GitHub response is logged and gives the existing 500", async (t) => {
	const logs: string[] = [];
	t.mock.method(console, "log", (line: string) => logs.push(line));
	const fetchImpl: FakeFetch = (url) => {
		if (url.endsWith("/repos/o/r")) return reply({ permissions: { push: true } });
		if (url.includes("/actions/runs")) return reply({ workflow_runs: [{ id: "not a number" }] });
		return reply({ data: { repository: { issues: { nodes: [] } } } });
	};
	const r = await api("/api/repos/o/r/runs", { method: "GET" }, fetchImpl);
	assert.equal(r.status, 500);
	assert.deepEqual(await r.json(), { error: "Unexpected error in the console API." });
	assert.ok(logs.some((l) => /^api error: GitHub workflow runs: .*at workflow_runs\[0\]\.id/s.test(l)), logs.join("\n"));
});

// ---------- cookies ----------

test("a correctly signed cookie whose payload doesn't parse reads as signed out", () => {
	const sign = (payload: string) => createHmac("sha256", KEY).update(payload).digest("base64url");
	const cookie = (name: string, data: unknown) => {
		const payload = Buffer.from(typeof data === "string" ? data : JSON.stringify(data)).toString("base64url");
		return new Request("https://relay.example/", { headers: { cookie: `${name}=${payload}.${sign(payload)}` } });
	};
	const later = Date.now() + 60_000;
	// The console session: no token, a numeric login, or not JSON at all.
	assert.equal(readConsoleSession(env, cookie("feanor_console", { login: "james", id: 1, exp: later })), null);
	assert.equal(readConsoleSession(env, cookie("feanor_console", { login: 7, id: 1, tok: "t", exp: later })), null);
	assert.equal(readConsoleSession(env, cookie("feanor_console", "{not json")), null);
	assert.equal(readConsoleSession(env, cookie("feanor_console", { login: "james", id: 1, tok: "t", exp: later }))?.login, "james");
	// The setup session: installations that aren't numbers, or not JSON (which used to throw).
	assert.equal(readSession(env, cookie("feanor_session", { org: "o", inst: ["9"], exp: later })), null);
	assert.equal(readSession(env, cookie("feanor_session", "{not json")), null);
	assert.deepEqual(readSession(env, cookie("feanor_session", { org: "o", inst: [9], exp: later }))?.inst, [9]);
});
