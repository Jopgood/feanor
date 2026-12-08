import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { installationInfo, permissionGaps } from "./github-app.ts";
import relay from "./index.ts";
import type { SetupSession } from "./schemas/cookies.ts";
import type { InstallationInfo } from "./schemas/github.ts";
import { sessionCookie } from "./setup.ts";
import { d1, header, mockFetch } from "./testing.ts";
import type { TestEnv } from "./testing.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = (): TestEnv => ({
	DB: d1(),
	TOKEN_ENCRYPTION_KEY: "k",
	GITHUB_APP_ID: "123",
	GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	GITHUB_APP_CLIENT_ID: "cid",
	GITHUB_APP_CLIENT_SECRET: "csec",
});
const cookie = (e: TestEnv, s: Omit<SetupSession, "exp">) => sessionCookie(e, s).split(";")[0] ?? "";
const location = (r: Response) => new URL(r.headers.get("location") ?? "", "https://x");

// ---------- the GitHub App install callback ----------

test("the GitHub install callback needs GitHub to confirm the installation", async (t) => {
	const e = env();
	mockFetch(t, async (url) =>
		url.includes("oauth/access_token") ? Response.json({ access_token: "u" })
			: Response.json({ installations: [{ id: 9 }] }));
	const ok = await relay.fetch(new Request("https://x/install/github?installation_id=9&code=c"), e);
	assert.equal(ok.status, 302);
	assert.equal(ok.headers.get("location"), "/setup");
	assert.match(ok.headers.get("set-cookie") ?? "", /feanor_session=/);
	assert.equal((await relay.fetch(new Request("https://x/install/github?installation_id=10&code=c"), e)).status, 403);
	assert.equal((await relay.fetch(new Request("https://x/install/github?installation_id=9"), e)).status, 400);
});

// ---------- Sign in with GitHub ----------

const get = (e: TestEnv, path: string, c?: string) => relay.fetch(new Request(`https://x${path}`, c ? { headers: { cookie: c } } : {}), e);

test("/signin/github redirects to the App's user authorization with a state cookie", async () => {
	const r = await get(env(), "/signin/github?next=/console");
	const loc = location(r);
	assert.equal(loc.origin + loc.pathname, "https://github.com/login/oauth/authorize");
	assert.equal(loc.searchParams.get("client_id"), "cid");
	assert.equal(loc.searchParams.get("redirect_uri"), "https://x/install/github");
	const cookie = r.headers.get("set-cookie") ?? "";
	assert.ok(cookie.includes(`feanor_signin=${loc.searchParams.get("state")}:%2Fconsole`));
	// An off-site return path falls back to /setup.
	const evil = await get(env(), "/signin/github?next=//evil.example");
	assert.match(evil.headers.get("set-cookie") ?? "", /:%2Fsetup;/);
});

test("the sign-in callback keeps the installations the user can see and returns to /setup", async (t) => {
	const e = env();
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r'), (10, 'o/other')");
	mockFetch(t, async (url) =>
		url.includes("oauth/access_token") ? Response.json({ access_token: "u" })
			: Response.json({ installations: [{ id: 9 }, { id: 77 }] }));
	const ok = await get(e, "/install/github?code=c&state=abc", "feanor_signin=abc:%2Fsetup");
	assert.equal(ok.status, 302);
	assert.equal(ok.headers.get("location"), "/setup");
	const session = (ok.headers.getSetCookie().find((c) => c.startsWith("feanor_session=")) ?? "").split(";")[0] ?? "";
	const back = await get(e, "/setup", session);
	assert.equal(back.status, 200);
	// Only installation 9 is both the user's and Feanor's.
	const { readSession } = await import("./setup.ts");
	assert.deepEqual(readSession(e, new Request("https://x", { headers: { cookie: session } }))?.inst, [9]);
});

test("the sign-in callback rejects a missing or wrong state", async (t) => {
	const e = env();
	mockFetch(t, async () => { throw new Error("must not call GitHub"); });
	assert.equal((await get(e, "/install/github?code=c&state=abc")).status, 400);
	assert.equal((await get(e, "/install/github?code=c&state=abc", "feanor_signin=zzz:%2Fsetup")).status, 400);
});

test("signing in without access to any installation does not write a session", async (t) => {
	const e = env();
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	mockFetch(t, async (url) =>
		url.includes("oauth/access_token") ? Response.json({ access_token: "u" })
			: Response.json({ installations: [{ id: 55 }] }));
	const r = await get(e, "/install/github?code=c&state=abc", "feanor_signin=abc:%2Fsetup");
	assert.equal(r.status, 403);
	assert.equal(r.headers.get("set-cookie"), null);
	assert.match(await r.text(), /No access/);
});

test("signing in keeps the Linear part of the session", async (t) => {
	const e = env();
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	mockFetch(t, async (url) =>
		url.includes("oauth/access_token") ? Response.json({ access_token: "u" })
			: Response.json({ installations: [{ id: 9 }] }));
	const r = await get(e, "/install/github?code=c&state=abc", `feanor_signin=abc:%2Fsetup; ${cookie(e, { org: "org1", inst: [] })}`);
	const { readSession } = await import("./setup.ts");
	const s = (r.headers.getSetCookie().find((c) => c.startsWith("feanor_session=")) ?? "").split(";")[0] ?? "";
	assert.deepEqual(readSession(e, new Request("https://x", { headers: { cookie: s } })), { org: "org1", inst: [9], exp: readSession(e, new Request("https://x", { headers: { cookie: s } }))?.exp });
});


// ---------- what an installation granted ----------

/** Everything Feanor asks for, with Secrets write. */
const FULL: InstallationInfo = {
	id: 9,
	account: { login: "o", type: "Organization" },
	permissions: { contents: "write", pull_requests: "write", issues: "write", workflows: "write", actions: "write", metadata: "read", secrets: "write" },
	events: ["installation_repositories", "pull_request_review"],
};

test("a full installation has no gaps, and Secrets write allows setting the secret", () => {
	const g = permissionGaps(FULL);
	assert.deepEqual([g.missing, g.optional, g.events], [[], [], []]);
	assert.deepEqual(g.secrets, { read: true, write: true });
	assert.equal(g.settingsUrl, "https://github.com/organizations/o/settings/installations/9");
});

test("missing Issues write is reported, and read access doesn't count as write", () => {
	const g = permissionGaps({ ...FULL, permissions: { ...FULL.permissions, issues: "read" } });
	assert.deepEqual(g.missing, ["Issues (write)"]);
	const none = permissionGaps({ ...FULL, permissions: {} });
	assert.equal(none.missing.length, 6);
});

test("missing Secrets is optional, not required", () => {
	const { secrets: _, ...rest } = FULL.permissions ?? {};
	const g = permissionGaps({ ...FULL, permissions: rest });
	assert.deepEqual(g.missing, []);
	assert.deepEqual(g.optional, ["Secrets (write)"]);
	assert.deepEqual(g.secrets, { read: false, write: false });
	assert.deepEqual(permissionGaps({ ...FULL, permissions: { ...rest, secrets: "read" } }).secrets, { read: true, write: false });
});

test("a missing Pull request review event is reported", () => {
	const g = permissionGaps({ ...FULL, events: ["installation_repositories"] });
	assert.deepEqual(g.events, ["Pull request review"]);
	assert.deepEqual(g.missing, []);
});

test("a personal installation links to the user's settings page, and GitHub's own link wins", () => {
	assert.equal(permissionGaps({ ...FULL, account: { login: "me", type: "User" } }).settingsUrl, "https://github.com/settings/installations/9");
	assert.equal(permissionGaps({ ...FULL, html_url: "https://github.com/x" }).settingsUrl, "https://github.com/x");
});

test("installationInfo reads the installation with the App JWT", async (t) => {
	const calls: [string, string | undefined][] = [];
	mockFetch(t, (url, init) => {
		calls.push([url, header(init, "Authorization")]);
		return Response.json(FULL);
	});
	const info = await installationInfo(env(), 9, fetch, async () => "jwt");
	assert.deepEqual(info.events, FULL.events);
	assert.deepEqual(calls, [["https://api.github.com/app/installations/9", "Bearer jwt"]]);
	mockFetch(t, () => new Response("no", { status: 404 }));
	await assert.rejects(installationInfo(env(), 9, fetch, async () => "jwt"), /installation 9: 404/);
});
