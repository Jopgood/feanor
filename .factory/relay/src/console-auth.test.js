import assert from "node:assert/strict";
import { test } from "node:test";
import { handleConsoleAuth, readConsoleSession } from "./console-auth.js";

const env = { GITHUB_APP_CLIENT_ID: "cid", GITHUB_APP_CLIENT_SECRET: "sec", TOKEN_ENCRYPTION_KEY: "k" };
const at = (path, cookie) => new Request(`https://relay.example${path}`, { headers: cookie ? { cookie } : {} });

test("start sends the user to GitHub with a state cookie and a safe return address", async () => {
	const r = await handleConsoleAuth(at("/console/auth/start?next=//evil.example"), env);
	assert.equal(r.status, 302);
	const to = new URL(r.headers.get("location"));
	assert.equal(to.origin + to.pathname, "https://github.com/login/oauth/authorize");
	assert.equal(to.searchParams.get("redirect_uri"), "https://relay.example/console/auth/callback");
	const cookie = r.headers.get("set-cookie");
	assert.ok(cookie.includes(`feanor_console_state=${to.searchParams.get("state")}:%2F;`));
});

test("callback checks the state, then sets a console session for the GitHub login", async () => {
	const calls = [];
	const fetchImpl = async (url, init) => {
		calls.push(url);
		if (url.endsWith("/access_token")) return { json: async () => ({ access_token: "ghu_abc" }) };
		return { ok: true, json: async () => ({ login: "james", id: 7 }) };
	};
	const bad = await handleConsoleAuth(at("/console/auth/callback?code=c&state=nope", "feanor_console_state=s1:%2Fall"), env, fetchImpl);
	assert.equal(bad.status, 400);
	const r = await handleConsoleAuth(at("/console/auth/callback?code=c&state=s1", "feanor_console_state=s1:%2Fall"), env, fetchImpl);
	assert.equal(r.status, 302);
	assert.equal(r.headers.get("location"), "/all");
	const set = r.headers.getSetCookie().find((c) => c.startsWith("feanor_console="));
	const s = readConsoleSession(env, at("/api/me", set.split(";")[0]));
	assert.equal(s.login, "james");
	assert.equal(s.id, 7);
	assert.ok(!set.includes("ghu_abc"));
});

test("signout clears the console cookie", async () => {
	const r = await handleConsoleAuth(at("/console/auth/signout"), env);
	assert.match(r.headers.get("set-cookie"), /^feanor_console=; .*Max-Age=0/);
	// Not "/": that would sign straight back in, as GitHub skips the prompt for an authorized App.
	assert.equal(r.headers.get("location"), "/console/auth/signedout");
	const page = await handleConsoleAuth(at("/console/auth/signedout"), {});
	assert.equal(page.status, 200);
	assert.match(await page.text(), /href="\/console\/auth\/start\?next=%2F"/);
});
