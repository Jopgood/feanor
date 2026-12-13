import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { installationInfo, permissionGaps } from "./github-app.ts";
import relay from "./index.ts";
import type { InstallationInfo } from "./schemas/github.ts";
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

// ---------- the GitHub App install callback ----------

const get = (e: TestEnv, path: string) => relay.fetch(new Request(`https://x${path}`), e);

test("the install callback, an update and the old sign-in callback all go to Add a project", async (t) => {
	const e = env();
	// Nothing is stored, so there is nothing to verify with GitHub: no calls at all.
	mockFetch(t, async () => { throw new Error("must not call GitHub"); });
	for (const path of [
		"/install/github?installation_id=9&setup_action=install&code=c",
		"/install/github?installation_id=9&setup_action=update",
		"/install/github?code=c&state=abc",
	]) {
		const r = await get(e, path);
		assert.equal(r.status, 302, path);
		assert.equal(r.headers.get("location"), "/#/add", path);
		assert.ok(r.headers.getSetCookie().every((c) => c.startsWith("feanor_signin=;") && /Max-Age=0/.test(c)), path);
	}
});

test("/install/github with no parameters starts the install, and a pending request says so", async () => {
	const r = await get({ ...env(), GITHUB_APP_SLUG: "feanor-app" }, "/install/github");
	assert.equal(r.headers.get("location"), "https://github.com/apps/feanor-app/installations/new");
	assert.equal((await get(env(), "/install/github")).status, 500);
	assert.match(await (await get(env(), "/install/github?setup_action=request")).text(), /needs approval/);
});

// ---------- Sign in with GitHub ----------

test("/signin/github is the console's sign-in, returning to Add a project or a same-origin path", async () => {
	assert.equal((await get(env(), "/signin/github")).headers.get("location"), "/console/auth/start?next=%2F%23%2Fadd");
	assert.equal((await get(env(), "/signin/github?next=/runs")).headers.get("location"), "/console/auth/start?next=%2Fruns");
	// An off-site return path falls back to Add a project.
	assert.equal((await get(env(), "/signin/github?next=//evil.example")).headers.get("location"), "/console/auth/start?next=%2F%23%2Fadd");
});

// ---------- what an installation granted ----------

/** Everything Feanor asks for, with Secrets write. */
const FULL: InstallationInfo = {
	id: 9,
	account: { login: "o", type: "Organization" },
	permissions: { contents: "write", pull_requests: "write", issues: "write", workflows: "write", actions: "write", metadata: "read", secrets: "write" },
	events: ["pull_request_review"],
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
	const g = permissionGaps({ ...FULL, events: [] });
	assert.deepEqual(g.events, ["Pull request review"]);
	assert.deepEqual(g.missing, []);
});

test("Installation repositories isn't required: GitHub sends it unsubscribed and never lists it", () => {
	assert.deepEqual(permissionGaps({ ...FULL, events: ["pull_request_review"] }).events, []);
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
