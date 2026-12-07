import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import type { Mock, TestContext } from "node:test";
import type { SetupSession } from "./schemas/cookies.ts";
import { saveWorkspace } from "./config.ts";
import relay from "./index.ts";
import { pointAt, sessionCookie } from "./setup.ts";
import { d1, header, mockFetch, sentJson } from "./testing.ts";
import type { TestEnv } from "./testing.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = (): TestEnv => ({
	DB: d1(),
	TOKEN_ENCRYPTION_KEY: "k",
	LINEAR_AGENT_WEBHOOK_SECRET: "whsec",
	GITHUB_WEBHOOK_SECRET: "hook",
	GITHUB_APP_ID: "123",
	GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	GITHUB_APP_CLIENT_ID: "cid",
	GITHUB_APP_CLIENT_SECRET: "csec",
});

const TEAMS = { data: { teams: { nodes: [
	{ id: "t1", name: "Core", key: "COR", projects: { nodes: [{ id: "p1", name: "App" }] } },
	{ id: "t2", name: "Web", key: "WEB", projects: { nodes: [] } },
] } } };

async function ready(t: TestContext): Promise<TestEnv> {
	const e = env();
	await saveWorkspace(e, "org1", "app1", { access_token: "lin_tok" });
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r'), (9, 'o/two')");
	mockFetch(t, async (url) => {
		if (url.startsWith("https://api.linear.app/graphql")) return Response.json(TEAMS);
		throw new Error(`unexpected fetch ${url}`);
	});
	return e;
}
const cookie = (e: TestEnv, s: Omit<SetupSession, "exp"> = { org: "org1", inst: [9] }) => sessionCookie(e, s).split(";")[0] ?? "";
const post = (e: TestEnv, path: string, fields: Record<string, string>, c = cookie(e)) =>
	relay.fetch(new Request(`https://x${path}`, { method: "POST", body: new URLSearchParams(fields), headers: { cookie: c } }), e);
const links = (e: TestEnv) => e.DB.raw.prepare("select linear_team_id t, linear_project_id p, repo from links order by t, p").all().map((r) => ({ ...r }));
const location = (r: Response) => new URL(r.headers.get("location") ?? "", "https://x");


test("/setup without a session offers the two installs", async () => {
	const r = await relay.fetch(new Request("https://x/setup"), env());
	const body = await r.text();
	assert.match(body, /\/install\/linear/);
	assert.match(body, /\/install\/github/);
	const forged = await relay.fetch(new Request("https://x/setup", { headers: { cookie: "feanor_session=e30.bad" } }), env());
	assert.match(await forged.text(), /1\. Add to Linear/);
});

test("/setup lists scopes and repos, and the Claude secret note", async (t) => {
	const e = await ready(t);
	const body = await (await relay.fetch(new Request("https://x/setup", { headers: { cookie: cookie(e) } }), e)).text();
	assert.match(body, /Core \/ App/);
	assert.match(body, /<option>o\/two<\/option>/);
	assert.match(body, /CLAUDE_CODE_OAUTH_TOKEN/);
});

test("linking stores one link per team/project and several per workspace", async (t) => {
	const e = await ready(t);
	assert.equal((await post(e, "/setup/link", { team: "t1", project: "", repo: "o/r" })).status, 302);
	await post(e, "/setup/link", { team: "t1", project: "p1", repo: "o/two" });
	await post(e, "/setup/link", { team: "t2", project: "", repo: "o/r" });
	// Linking a team again moves it, it does not add a second row.
	await post(e, "/setup/link", { team: "t1", project: "", repo: "o/two" });
	assert.deepEqual(links(e), [
		{ t: "t1", p: "", repo: "o/two" },
		{ t: "t1", p: "p1", repo: "o/two" },
		{ t: "t2", p: "", repo: "o/r" },
	]);
});

test("linking rejects unknown teams, uninstalled repos, bad sessions and other origins", async (t) => {
	const e = await ready(t);
	assert.equal((await post(e, "/setup/link", { team: "nope", project: "", repo: "o/r" })).status, 400);
	assert.equal((await post(e, "/setup/link", { team: "t1", project: "p9", repo: "o/r" })).status, 400);
	assert.equal((await post(e, "/setup/link", { team: "t1", project: "", repo: "x/other" })).status, 400);
	assert.equal((await post(e, "/setup/link", { team: "t1", project: "", repo: "o/r" }, "")).status, 200); // no session: the page
	const cross = await relay.fetch(new Request("https://x/setup/link", {
		method: "POST", body: new URLSearchParams({ team: "t1", project: "", repo: "o/r" }),
		headers: { cookie: cookie(e), origin: "https://evil.example" },
	}), e);
	assert.equal(cross.status, 403);
	assert.deepEqual(links(e), []);
});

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

/** Mocks GitHub for o/r: `existing` lists paths already on its default branch. Returns the recorded calls. */
/** A git tree entry the template code posts. */
interface TreeEntry {
	path: string;
	content: string;
}
/** One recorded call: method, URL, and the JSON body sent. */
type Call = [string, string, { tree: TreeEntry[]; base?: string } | undefined];

async function mockTemplate(t: TestContext, existing: string[] = []) {
	const e = await ready(t);
	e.DB.raw.exec("INSERT INTO links VALUES ('org1','t1','','o/r')");
	// The App is also installed on the template repo, so reads are signed in.
	e.DB.raw.exec("INSERT INTO installations VALUES (5, 'jopgood/feanor')");
	const calls: Call[] = [];
	const auth: (string | undefined)[] = [];
	const files: Record<string, string> = {
		".factory/templates/factory.yaml": "name: F\nrepositories:\n  - owner: Jopgood\n    name: feanor\nagentDefaults:\n  model: sonnet\n",
		".factory/templates/factory-caller.yml": "caller @v1",
		".factory/stages/spec.md": "spec",
		".factory/relay/src/index.ts": "worker",
		".github/workflows/factory.yml": "reusable",
		"README.md": "readme",
	};
	// ready() mocked fetch; this test replaces that mock.
	(globalThis.fetch as Mock<typeof fetch>).mock.restore();
	mockFetch(t, async (u, init) => {
		calls.push([init.method ?? "GET", u, sentJson<Call[2]>(init)]);
		if (u.includes("/repos/Jopgood/feanor/")) auth.push(header(init, "Authorization"));
		if (u.startsWith("https://api.linear.app")) return Response.json(TEAMS);
		if (u.includes("/app/installations/5/")) return Response.json({ token: "ghs_template" });
		if (u.includes("/app/installations/")) return Response.json({ token: "ghs" });
		if (u.includes("/repos/Jopgood/feanor/git/trees/"))
			return Response.json({ tree: Object.keys(files).map((path) => ({ path, type: "blob", mode: "100644", sha: `sha:${path}` })) });
		if (u.includes("/repos/o/r/git/trees/basetree"))
			return Response.json({ tree: existing.map((path) => ({ path, type: "blob" })) });
		const blob = /git\/blobs\/sha:(.+)$/.exec(u);
		if (blob) return Response.json({ content: Buffer.from(files[blob[1] ?? ""] ?? "").toString("base64") });
		if (u === "https://api.github.com/repos/o/r") return Response.json({ default_branch: "main" });
		if (u.endsWith("/git/ref/heads/main")) return Response.json({ object: { sha: "base" } });
		if (u.endsWith("/git/commits/base")) return Response.json({ tree: { sha: "basetree" } });
		if (u.endsWith("/git/trees")) return Response.json({ sha: "newtree" });
		if (u.endsWith("/git/commits")) return Response.json({ sha: "newcommit" });
		if (u.endsWith("/git/refs")) return Response.json({});
		if (u.endsWith("/pulls")) return Response.json({ html_url: "https://github.com/o/r/pull/1" });
		throw new Error(`unexpected fetch ${u}`);
	});
	return { e, calls, auth };
}

/** The JSON body of the first call to a URL ending in `suffix`. */
function sent(calls: Call[], suffix: string): NonNullable<Call[2]> {
	const body = calls.find(([, u]) => u.endsWith(suffix))?.[2];
	assert.ok(body, `a call to ${suffix}`);
	return body;
}

test("the template pull request writes only the caller and factory.yaml", async (t) => {
	const { e, calls, auth } = await mockTemplate(t);
	const r = await post(e, "/setup/template", { repo: "o/r" });
	assert.equal(r.status, 302);
	assert.equal(r.headers.get("location"), "/setup?pr=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fpull%2F1");
	const tree = sent(calls, "/git/trees");
	assert.deepEqual(tree.tree.map((x) => x.path), [".github/workflows/factory.yml", ".factory/factory.yaml"]);
	assert.equal(tree.tree[0]?.content, "caller @v1");
	assert.match(tree.tree[1]?.content ?? "", /- owner: o\n {4}name: r\n/);
	const pr = sent(calls, "/pulls");
	assert.equal(pr.base, "main");
	assert.ok(auth.length > 1 && auth.every((a) => a === "Bearer ghs_template"));
	// Everything written goes to o/r, never anywhere else.
	assert.ok(calls.filter(([m]) => m === "POST").every(([, u]) => /\/app\/installations\/|\/repos\/o\/r\//.test(u)));
});

test("the template pull request skips paths that already exist and never overwrites", async (t) => {
	const { e, calls } = await mockTemplate(t, [".factory/factory.yaml", ".factory/stages/x.md"]);
	assert.equal((await post(e, "/setup/template", { repo: "o/r" })).status, 302);
	const tree = sent(calls, "/git/trees");
	assert.deepEqual(tree.tree.map((x) => x.path), [".github/workflows/factory.yml"]);
});

test("the template pull request opens nothing when everything exists", async (t) => {
	const { e, calls } = await mockTemplate(t, [".factory/factory.yaml", ".github/workflows/factory.yml"]);
	const r = await post(e, "/setup/template", { repo: "o/r" });
	assert.equal(r.status, 200);
	assert.match(await r.text(), /already has/);
	assert.equal(calls.filter(([m, u]) => m === "POST" && /\/repos\/o\/r\//.test(u)).length, 0);
});

test("the template pull request needs a link and an installed repo", async (t) => {
	const e = await ready(t);
	assert.equal((await post(e, "/setup/template", { repo: "o/r" })).status, 400);
});

test("pointAt rewrites only the repositories block", () => {
	assert.equal(
		pointAt("a: 1\nrepositories:\n  - owner: A\n    name: b\nz: 2\n", "o/r"),
		"a: 1\nrepositories:\n  - owner: o\n    name: r\nz: 2\n",
	);
});

test("uninstalling the GitHub App deletes the links for its repositories", async (t) => {
	const e = await ready(t);
	e.DB.raw.exec("INSERT INTO installations VALUES (10, 'p/q'); INSERT INTO links VALUES ('org1','t1','','o/r'), ('org1','t2','','o/two'), ('org1','t1','p1','p/q')");
	const hook = (event: string, payload: unknown) => {
		const body = JSON.stringify(payload);
		return relay.fetch(new Request("https://x/github", { method: "POST", body, headers: {
			"x-github-event": event, "x-hub-signature-256": `sha256=${createHmac("sha256", "hook").update(body).digest("hex")}` } }), e);
	};
	await hook("installation_repositories", { installation: { id: 9 }, repositories_removed: [{ full_name: "o/two" }] });
	assert.deepEqual(links(e).map((l) => l.repo), ["o/r", "p/q"]);
	await hook("installation", { action: "deleted", installation: { id: 9 } });
	assert.deepEqual(links(e).map((l) => l.repo), ["p/q"]);
	assert.equal(e.DB.raw.prepare("select count(*) n from installations where github_installation_id = 9").get()?.n, 0);
});

test("uninstalling the Linear app deletes the token and the links", async (t) => {
	const e = await ready(t);
	await saveWorkspace(e, "org2", "app2", { access_token: "other" });
	e.DB.raw.exec("INSERT INTO links VALUES ('org1','t1','','o/r'), ('org1','t2','','o/two'), ('org2','t9','','o/r')");
	const body = JSON.stringify({ type: "OAuthApp", action: "revoked", organizationId: "org1", webhookTimestamp: Date.now() });
	const r = await relay.fetch(new Request("https://x/linear-agent", { method: "POST", body, headers: {
		"linear-signature": createHmac("sha256", "whsec").update(body).digest("hex") } }), e);
	assert.equal(r.status, 200);
	assert.deepEqual(e.DB.raw.prepare("select linear_org_id o from workspaces").all().map((x) => x.o), ["org2"]);
	assert.deepEqual(e.DB.raw.prepare("select linear_org_id o from links").all().map((x) => x.o), ["org2"]);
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

test("an expired session asks to sign in, not to install, once the App is installed", async () => {
	const e = env();
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	const old = sessionCookie(e, { org: "org1", inst: [9] }, Date.now() - 9 * 24 * 3600 * 1000).split(";")[0] ?? "";
	const body = await (await get(e, "/setup", old)).text();
	assert.match(body, /session has expired/);
	assert.match(body, /\/signin\/github/);
	assert.doesNotMatch(body, /Install the GitHub App/);
	// With no installation anywhere, the install link stays.
	const none = env();
	assert.match(await (await get(none, "/setup")).text(), /Install the GitHub App/);
});

test("a session with only the Linear part asks to sign in to make changes", async (t) => {
	const e = await ready(t);
	const body = await (await get(e, "/setup", cookie(e, { org: "org1", inst: [] }))).text();
	assert.match(body, /Sign in with GitHub<\/a> to make changes/);
	assert.doesNotMatch(body, /Install the GitHub App/);
});
