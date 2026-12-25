import assert from "node:assert/strict";
import { test } from "node:test";
import { saveWorkspace } from "./integrations/linear/config.ts";
import { handleConsoleAuth } from "./console-auth.ts";
import { consoleCookie, readConsoleSession } from "./console-session.ts";
import { d1, mockFetch, testEnv } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import type { FetchFn } from "./types/fetch.ts";

const env = testEnv({ GITHUB_APP_CLIENT_ID: "cid", GITHUB_APP_CLIENT_SECRET: "sec", TOKEN_ENCRYPTION_KEY: "k" });
const at = (path: string, cookie?: string) => new Request(`https://relay.example${path}`, { headers: cookie ? { cookie } : {} });

test("start sends the user to GitHub with a state cookie and a safe return address", async () => {
	const r = await handleConsoleAuth(at("/console/auth/start?next=//evil.example"), env);
	assert.equal(r.status, 302);
	const to = new URL(r.headers.get("location") ?? "");
	assert.equal(to.origin + to.pathname, "https://github.com/login/oauth/authorize");
	assert.equal(to.searchParams.get("redirect_uri"), "https://relay.example/console/auth/callback");
	const cookie = r.headers.get("set-cookie") ?? "";
	assert.ok(cookie.includes(`feanor_console_state=${to.searchParams.get("state")}:%2F;`));
});

test("start keeps a console path and query as the return address", async () => {
	for (const next of ["/all", "/add/o/n", "/r/o/n/activity?level=error&at=1-2"]) {
		const r = await handleConsoleAuth(at(`/console/auth/start?next=${encodeURIComponent(next)}`), env);
		assert.ok((r.headers.get("set-cookie") ?? "").includes(`:${encodeURIComponent(next)};`), next);
	}
});

test("callback checks the state, then sets a console session for the GitHub login", async () => {
	const calls: string[] = [];
	const fetchImpl: FetchFn = async (url) => {
		calls.push(url);
		if (url.endsWith("/access_token")) return Response.json({ access_token: "ghu_abc", expires_in: 28_800 });
		return Response.json({ login: "james", id: 7 });
	};
	const bad = await handleConsoleAuth(at("/console/auth/callback?code=c&state=nope", "feanor_console_state=s1:%2Fall"), env, fetchImpl);
	assert.equal(bad.status, 400);
	const r = await handleConsoleAuth(at("/console/auth/callback?code=c&state=s1", "feanor_console_state=s1:%2Fall"), env, fetchImpl);
	assert.equal(r.status, 302);
	assert.equal(r.headers.get("location"), "/all");
	// A path with a query comes back as it was.
	const back = await handleConsoleAuth(at("/console/auth/callback?code=c&state=s2", `feanor_console_state=s2:${encodeURIComponent("/r/o/n/activity?level=error")}`), env, fetchImpl);
	assert.equal(back.headers.get("location"), "/r/o/n/activity?level=error");
	const set = r.headers.getSetCookie().find((c) => c.startsWith("feanor_console=")) ?? "";
	const s = readConsoleSession(env, at("/api/me", set.split(";")[0]));
	assert.equal(s?.login, "james");
	assert.equal(s?.id, 7);
	// The session lasts as long as GitHub's 8-hour token, not a week.
	assert.match(set, /Max-Age=28(799|800)$/);
	assert.ok(!set.includes("ghu_abc"));
});

test("signout clears the console cookie", async () => {
	const r = await handleConsoleAuth(at("/console/auth/signout"), env);
	assert.match(r.headers.get("set-cookie") ?? "", /^feanor_console=; .*Max-Age=0/);
	// Not "/": that would sign straight back in, as GitHub skips the prompt for an authorized App.
	assert.equal(r.headers.get("location"), "/console/auth/signedout");
	const page = await handleConsoleAuth(at("/console/auth/signedout"), testEnv());
	assert.equal(page.status, 200);
	assert.match(await page.text(), /href="\/console\/auth\/start\?next=%2F"/);
});

// ---------- Connect Linear ----------

async function linearEnv(): Promise<{ e: TestEnv; session: string }> {
	const e: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: "k", LINEAR_CLIENT_ID: "lid", LINEAR_CLIENT_SECRET: "lsec", GITHUB_APP_CLIENT_ID: "cid", GITHUB_APP_CLIENT_SECRET: "sec" };
	await saveWorkspace(e, "org1", "app1", { access_token: "app" });
	const session = (await consoleCookie(e, { login: "me", id: 1, token: "t" })).split(";")[0] ?? "";
	return { e, session };
}

test("Connect Linear asks Linear for a read-only user authorization", async () => {
	const { e, session } = await linearEnv();
	const r = await handleConsoleAuth(at("/console/auth/linear", session), e);
	const to = new URL(r.headers.get("location") ?? "");
	assert.equal(to.origin + to.pathname, "https://linear.app/oauth/authorize");
	assert.equal(to.searchParams.get("scope"), "read");
	assert.equal(to.searchParams.get("actor"), "user");
	assert.equal(to.searchParams.get("redirect_uri"), "https://relay.example/console/auth/linear/callback");
	assert.match(r.headers.get("set-cookie") ?? "", new RegExp(`feanor_linear_state=${to.searchParams.get("state")};`));
	// Signed out: sign in to GitHub first, then come back to Add a project.
	assert.equal((await handleConsoleAuth(at("/console/auth/linear"), e)).headers.get("location"), "/console/auth/start?next=%2Fadd");
});

test("the Connect Linear callback stores the workspace in the console session when Feanor is added to it", async (t) => {
	const { e, session } = await linearEnv();
	let org = "org1";
	mockFetch(t, (url) =>
		url === "https://api.linear.app/oauth/token" ? Response.json({ access_token: "user" }) : Response.json({ data: { organization: { id: org, name: "Acme" } } }));
	const cookie = `${session}; feanor_linear_state=s1`;
	assert.equal((await handleConsoleAuth(at("/console/auth/linear/callback?code=c&state=bad", cookie), e)).status, 400);
	const r = await handleConsoleAuth(at("/console/auth/linear/callback?code=c&state=s1", cookie), e);
	assert.equal(r.status, 302);
	assert.equal(r.headers.get("location"), "/add");
	const set = r.headers.getSetCookie().find((c) => c.startsWith("feanor_console=")) ?? "";
	const s = readConsoleSession(e, at("/", set.split(";")[0]));
	assert.equal(s?.org, "org1");
	assert.equal(s?.login, "me");
	// A workspace that hasn't added Feanor gets "Add to Linear" and no session change.
	org = "org9";
	const missing = await handleConsoleAuth(at("/console/auth/linear/callback?code=c&state=s1", cookie), e);
	assert.equal(missing.status, 409);
	assert.match(await missing.text(), /\/install\/linear/);
	assert.equal(missing.headers.get("set-cookie"), null);
});

test("Connect Linear returns to the page that started it, through the GitHub sign-in too", async (t) => {
	const { e, session } = await linearEnv();
	const next = "/r/o/r/integrations";
	const path = `/console/auth/linear?next=${encodeURIComponent(next)}`;
	assert.equal((await handleConsoleAuth(at(path), e)).headers.get("location"), `/console/auth/start?next=${encodeURIComponent(next)}`);
	const start = await handleConsoleAuth(at(path, session), e);
	const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
	mockFetch(t, (url) =>
		url === "https://api.linear.app/oauth/token" ? Response.json({ access_token: "user" }) : Response.json({ data: { organization: { id: "org1", name: "Acme" } } }));
	const cookie = `${session}; ${start.headers.get("set-cookie")?.split(";")[0]}`;
	assert.equal((await handleConsoleAuth(at(`/console/auth/linear/callback?code=c&state=${state}`, cookie), e)).headers.get("location"), next);
	assert.equal((await handleConsoleAuth(at(`/console/auth/linear/callback?code=c&state=${state}:`, cookie), e)).status, 400);
});
