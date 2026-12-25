import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { beforeEach, test } from "node:test";
import type { TestContext } from "node:test";
import { clearCache, handleApi } from "./api.ts";
import { saveWorkspace } from "./integrations/linear/config.ts";
import { consoleCookie, consoleCookieWithOrg, readConsoleSession } from "./console-session.ts";
import { clearVisibleCache } from "./data/user-access.ts";
import { clearManageCache } from "./projects.ts";
import { d1, fakeAuth, header, mockFetch, sentJson, workersFetch } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import type { ProjectState } from "./types/projects.ts";

beforeEach(() => {
	clearCache();
	clearVisibleCache();
	clearManageCache();
});

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KEY = "k";
const auth = fakeAuth();

async function env(): Promise<TestEnv> {
	const e: TestEnv = {
		DB: d1(),
		TOKEN_ENCRYPTION_KEY: KEY,
		LINEAR_CLIENT_ID: "lid",
		GITHUB_APP_ID: "1",
		GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
		GITHUB_APP_SLUG: "feanor-app",
		TEMPLATE_TOKEN: "tpl",
	};
	await saveWorkspace(e, "org1", "app1", { access_token: "lin1" });
	await saveWorkspace(e, "org2", "app2", { access_token: "lin2" });
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r'), (9, 'o/other'), (5, 'x/y')");
	return e;
}

/** A console cookie for user 1, connected to `org` when given. */
async function cookie(e: TestEnv, org?: string): Promise<string> {
	const c = (await consoleCookie(e, { login: "me", id: 1, token: "user-token" })).split(";")[0] ?? "";
	if (!org) return c;
	const s = readConsoleSession(e, new Request("https://w.example", { headers: { cookie: c } }));
	assert.ok(s);
	return consoleCookieWithOrg(e, s, org).split(";")[0] ?? "";
}

interface Seen {
	method: string;
	url: string;
	auth: string | undefined;
	body: unknown;
}

interface Fake {
	/** Installations `GET /user/installations` lists. */
	installations?: number[];
	admin?: boolean;
	permissions?: Record<string, string>;
	events?: string[];
	/** GitHub rejects the user's own token, as it does once the 8-hour token expires. */
	expired?: boolean;
	secrets?: string[];
	secretPut?: Response;
}

const FULL = { contents: "write", pull_requests: "write", issues: "write", workflows: "write", actions: "write", metadata: "read", secrets: "write" };
const TEAMS = { data: { teams: { nodes: [
	{ id: "t1", name: "Core", key: "COR", projects: { nodes: [{ id: "p1", name: "App" }] } },
	{ id: "t2", name: "Web", key: "WEB", projects: { nodes: [] } },
] } } };

/** A fake GitHub and Linear for the user, the App and o/r. Every call is recorded. */
function fake(t: TestContext, f: Fake = {}): Seen[] {
	const seen: Seen[] = [];
	mockFetch(t, (u, init) => {
		const method = init.method ?? "GET";
		seen.push({ method, url: u, auth: header(init, "Authorization"), body: typeof init.body === "string" ? init.body : undefined });
		if (u === "https://api.linear.app/graphql") return Response.json(TEAMS);
		const path = u.replace("https://api.github.com", "");
		if (f.expired && header(init, "Authorization") === "Bearer user-token") return Response.json({ message: "Bad credentials" }, { status: 401 });
		if (path.startsWith("/user/installations?"))
			return Response.json({ installations: (f.installations ?? [9]).map((id) => ({ id, account: { login: "o", type: "Organization" } })) });
		if (path.startsWith("/user/installations/9/repositories"))
			return Response.json({ repositories: [{ full_name: "o/r", permissions: { admin: f.admin ?? true } }, { full_name: "o/other", permissions: { admin: false } }] });
		if (path === "/repos/o/r" && header(init, "Authorization") === "Bearer user-token") return Response.json({ permissions: { admin: f.admin ?? true, push: true } });
		if (path === "/app/installations/9")
			return Response.json({ id: 9, account: { login: "o", type: "Organization" }, permissions: f.permissions ?? FULL, events: f.events ?? ["pull_request_review"] });
		if (path.startsWith("/repos/o/r/actions/secrets?")) return Response.json({ total_count: 1, secrets: (f.secrets ?? []).map((name) => ({ name })) });
		if (path === "/repos/o/r/actions/secrets/public-key") return Response.json({ key: "cHVibGlj", key_id: "kid" });
		if (method === "PUT" && path.startsWith("/repos/o/r/actions/secrets/")) return f.secretPut ?? new Response(null, { status: 201 });
		// The setup step: a repository with nothing yet and no setup pull request.
		if (path === "/repos/o/r") return Response.json({ default_branch: "main" });
		if (path === "/repos/o/r/git/ref/heads/main") return Response.json({ object: { sha: "base" } });
		if (path === "/repos/o/r/git/commits/base") return Response.json({ tree: { sha: "tree" } });
		if (path.startsWith("/repos/o/r/git/trees/tree")) return Response.json({ tree: [] });
		if (path.startsWith("/repos/o/r/pulls?state=open")) return Response.json([]);
		if (path === "/repos/o/r/pulls/7") return Response.json({ number: 7, title: "Add", html_url: "h", state: "open", mergeable_state: "clean", head: { ref: "feanor/setup-1", sha: "s" } });
		if (path === "/repos/o/r/rules/branches/main") return Response.json([]);
		if (method === "PUT" && path === "/repos/o/r/pulls/7/merge") return Response.json({ message: "Base branch was modified." }, { status: 405 });
		return new Response(`unexpected ${method} ${u}`, { status: 599 });
	});
	return seen;
}

/** What the routes answer, for the fields the tests read. */
interface Answer {
	error: string;
	linkedTo: string;
	moved: string | null;
	links: { team: string; project: string }[];
	org: string | null;
	teams: { id: string; name: string; key: string; projects: { id: string; name: string }[] }[];
	repos: { repo: string; installationId: number; admin: boolean; linked: boolean }[];
	installations: { id: number; account: string | null; settingsUrl: string }[];
	installUrl: string | null;
}
// The routes' own JSON; each test asserts the fields it reads.
const read = async (r: Response): Promise<Answer> => (await r.json()) as Answer;

async function api(e: TestEnv, method: string, path: string, c: string, body?: unknown): Promise<Response> {
	const init: RequestInit = { method, headers: { cookie: c, "Content-Type": "application/json" } };
	if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);
	// fetch as Workers runs it, so a `deps.fetch(…)` call fails here as it does in production.
	return handleApi(new Request(`https://w.example/api${path}`, init), e, workersFetch, auth);
}

/** Every row the tests could have written, to check a route wrote nothing. */
const dump = (e: TestEnv) =>
	["workspaces", "installations", "links", "sessions", "events", "connections", "routes", "task_origins"].map((t) => JSON.stringify(e.DB.raw.prepare(`SELECT * FROM ${t}`).all()));
const links = (e: TestEnv) =>
	e.DB.raw.prepare("SELECT linear_org_id o, linear_team_id t, linear_project_id p, repo FROM links ORDER BY o, t, p").all().map((r) => ({ ...r }));

// ---------- canManage ----------

test("a repository whose installation the user can't reach is a 404", async (t) => {
	const e = await env();
	fake(t, { installations: [77] });
	const r = await api(e, "GET", "/projects/o/r", await cookie(e, "org1"));
	assert.equal(r.status, 404);
	assert.deepEqual(await r.json(), { error: "Not found." });
});

test("a repository the user isn't an admin of is a 404, for reads and writes", async (t) => {
	const e = await env();
	const seen = fake(t, { admin: false });
	const c = await cookie(e, "org1");
	assert.equal((await api(e, "GET", "/projects/o/r", c)).status, 404);
	assert.equal((await api(e, "PUT", "/projects/o/r/secret", c, { name: "ANTHROPIC_API_KEY", encrypted_value: "A".repeat(64), key_id: "kid" })).status, 404);
	assert.equal(seen.filter((s) => s.method === "PUT").length, 0);
});

test("a repository without the App, or a malformed name, is a 404 without asking GitHub", async (t) => {
	const e = await env();
	const seen = fake(t);
	const c = await cookie(e, "org1");
	assert.equal((await api(e, "GET", "/projects/o/unknown", c)).status, 404);
	assert.equal((await api(e, "GET", "/projects/o/r%20x", c)).status, 404);
	// Only the request's access is built (each installed repository's push check, once, cached):
	// nothing asks about the named repository or the user's installations.
	assert.deepEqual(seen.map((s) => s.url).sort(), ["https://api.github.com/repos/o/other", "https://api.github.com/repos/o/r", "https://api.github.com/repos/x/y"]);
});

test("installation access and admin together allow it, and the check is cached per user", async (t) => {
	const e = await env();
	const seen = fake(t);
	const c = await cookie(e, "org1");
	const r = await api(e, "GET", "/projects/O/R", c);
	assert.equal(r.status, 200);
	const s: ProjectState = await r.json();
	assert.equal(s.repo, "o/r");
	assert.equal(s.installationId, 9);
	await api(e, "GET", "/projects/o/r", c);
	assert.equal(seen.filter((x) => x.url.includes("/user/installations?")).length, 1);
	// The user's own token checks access; the App's token never does.
	assert.ok(seen.filter((x) => x.url.includes("/user/installations")).every((x) => x.auth === "Bearer user-token"));
});

test("the API needs a console session", async () => {
	const e = await env();
	assert.equal((await api(e, "GET", "/projects", "")).status, 401);
});

test("an expired GitHub sign-in is a 401, so the console signs in again, not a GitHub error or a 404", async (t) => {
	const e = await env();
	fake(t, { expired: true });
	const c = await cookie(e, "org1");
	for (const path of ["/projects", "/projects/o/r"]) {
		const r = await api(e, "GET", path, c);
		assert.equal(r.status, 401, path);
		assert.deepEqual(await r.json(), { error: "Your GitHub sign-in has expired. Sign in again." });
	}
});

// ---------- the list and the state ----------

test("the list marks linked repositories and admin access", async (t) => {
	const e = await env();
	e.DB.raw.exec("INSERT INTO links VALUES ('org2','t9','','O/R')");
	fake(t);
	const r = await read(await api(e, "GET", "/projects", await cookie(e)));
	assert.deepEqual(r.repos, [
		{ repo: "o/other", installationId: 9, admin: false, linked: false },
		{ repo: "o/r", installationId: 9, admin: true, linked: true },
	]);
	assert.deepEqual(r.installations, [{ id: 9, account: "o", settingsUrl: "https://github.com/organizations/o/settings/installations/9" }]);
	assert.equal(r.installUrl, "https://github.com/apps/feanor-app/installations/new");
});

test("the state reports missing Issues write and a missing Pull request review event, with Secrets optional", async (t) => {
	const e = await env();
	const { secrets: _, ...noSecrets } = FULL;
	fake(t, { permissions: { ...noSecrets, issues: "read" }, events: [] });
	const s: ProjectState = await (await api(e, "GET", "/projects/o/r", await cookie(e, "org1"))).json();
	assert.ok(!("error" in s.permissions));
	assert.deepEqual(s.permissions.missing, ["Issues (write)"]);
	assert.deepEqual(s.permissions.events, ["Pull request review"]);
	assert.deepEqual(s.permissions.optional, ["Secrets (write)"]);
	// Without Secrets the Worker can't tell whether the secret exists.
	assert.deepEqual(s.secret, { readable: false, writable: false, present: [], done: false });
	assert.ok(!("error" in s.setup));
	assert.equal(s.setup.done, false);
	assert.equal(s.setup.pr, null);
});

test("the state shows the secret as done when either name exists, and links in this and other workspaces", async (t) => {
	const e = await env();
	e.DB.raw.exec("INSERT INTO links VALUES ('org1','t1','','o/r'), ('org2','t9','','o/r')");
	fake(t, { secrets: ["OTHER", "ANTHROPIC_API_KEY"] });
	const s: ProjectState = await (await api(e, "GET", "/projects/o/r", await cookie(e, "org1"))).json();
	assert.deepEqual(s.secret, { readable: true, writable: true, present: ["ANTHROPIC_API_KEY"], done: true });
	assert.deepEqual(s.links, [{ team: "t1", project: "" }]);
	assert.equal(s.otherOrgLinks, 1);
	assert.deepEqual(s.linear, { org: "org1" });
});

test("a step that fails to load is that step's error, and the others still load", async (t) => {
	const e = await env();
	// The installation read fails: the permissions step errs, setup still loads.
	mockFetch(t, (u, init) => {
		if (u === "https://api.github.com/app/installations/9") return Response.json({ message: "Bad credentials" }, { status: 401 });
		return fakeOnce(u, init);
	});
	const s: ProjectState = await (await api(e, "GET", "/projects/o/r", await cookie(e, "org1"))).json();
	assert.ok("error" in s.permissions);
	assert.ok(!("error" in s.setup));
});

/** The default fake's answers, for a test that overrides one route. */
function fakeOnce(u: string, init: RequestInit): Response {
	const path = u.replace("https://api.github.com", "");
	if (path.startsWith("/user/installations?")) return Response.json({ installations: [{ id: 9 }] });
	if (path === "/repos/o/r" && header(init, "Authorization") === "Bearer user-token") return Response.json({ permissions: { admin: true } });
	if (path === "/repos/o/r") return Response.json({ default_branch: "main" });
	if (path === "/repos/o/r/git/ref/heads/main") return Response.json({ object: { sha: "base" } });
	if (path === "/repos/o/r/git/commits/base") return Response.json({ tree: { sha: "tree" } });
	if (path.startsWith("/repos/o/r/git/trees/tree")) return Response.json({ tree: [] });
	if (path.startsWith("/repos/o/r/pulls?state=open")) return Response.json([]);
	return new Response("unexpected", { status: 599 });
}

// ---------- link ----------

test("linking upserts one row per team or project in the session's workspace", async (t) => {
	const e = await env();
	fake(t);
	const c = await cookie(e, "org1");
	assert.equal((await api(e, "PUT", "/projects/o/r/link", c, { team: "t1" })).status, 200);
	const r = await api(e, "PUT", "/projects/o/r/link", c, { team: "t1", project: "p1" });
	assert.deepEqual((await read(r)).links, [{ team: "t1", project: "" }, { team: "t1", project: "p1" }]);
	// The same link again changes nothing.
	assert.equal((await api(e, "PUT", "/projects/o/r/link", c, { team: "t1" })).status, 200);
	assert.deepEqual(links(e), [
		{ o: "org1", t: "t1", p: "", repo: "o/r" },
		{ o: "org1", t: "t1", p: "p1", repo: "o/r" },
	]);
});

test("moving a link without confirm is a 409 naming the other repository, and with confirm it moves", async (t) => {
	const e = await env();
	e.DB.raw.exec("INSERT INTO links VALUES ('org1','t2','','o/other')");
	fake(t);
	const c = await cookie(e, "org1");
	const refused = await api(e, "PUT", "/projects/o/r/link", c, { team: "t2" });
	assert.equal(refused.status, 409);
	const body = await read(refused);
	assert.equal(body.linkedTo, "o/other");
	assert.match(body.error, /o\/other/);
	assert.deepEqual(links(e), [{ o: "org1", t: "t2", p: "", repo: "o/other" }]);
	assert.equal((await api(e, "PUT", "/projects/o/r/link", c, { team: "t2", confirm: false })).status, 409);

	const moved = await api(e, "PUT", "/projects/o/r/link", c, { team: "t2", confirm: true });
	assert.equal(moved.status, 200);
	assert.equal((await read(moved)).moved, "o/other");
	assert.deepEqual(links(e), [{ o: "org1", t: "t2", p: "", repo: "o/r" }]);
});

test("linking needs Connect Linear, a known team or project, and a valid body", async (t) => {
	const e = await env();
	fake(t);
	assert.equal((await api(e, "PUT", "/projects/o/r/link", await cookie(e), { team: "t1" })).status, 409);
	const c = await cookie(e, "org1");
	assert.equal((await api(e, "PUT", "/projects/o/r/link", c, { team: "nope" })).status, 400);
	assert.equal((await api(e, "PUT", "/projects/o/r/link", c, { team: "t2", project: "p1" })).status, 400);
	assert.equal((await api(e, "PUT", "/projects/o/r/link", c, { project: "p1" })).status, 400);
	assert.equal((await api(e, "PUT", "/projects/o/r/link", c, "not json")).status, 400);
	assert.deepEqual(links(e), []);
});

test("unlinking deletes only the session workspace's links to the repository", async (t) => {
	const e = await env();
	e.DB.raw.exec("INSERT INTO links VALUES ('org1','t1','','o/r'), ('org1','t1','p1','O/R'), ('org1','t2','','o/other'), ('org2','t9','','o/r')");
	fake(t);
	const r = await api(e, "DELETE", "/projects/o/r/link", await cookie(e, "org1"));
	assert.deepEqual(await r.json(), { deleted: 2, otherOrgLinks: 1 });
	assert.deepEqual(links(e), [
		{ o: "org1", t: "t2", p: "", repo: "o/other" },
		{ o: "org2", t: "t9", p: "", repo: "o/r" },
	]);
});

test("a write from another origin is refused", async (t) => {
	const e = await env();
	fake(t);
	const r = await handleApi(
		new Request("https://w.example/api/projects/o/r/link", { method: "PUT", body: JSON.stringify({ team: "t1" }), headers: { cookie: await cookie(e, "org1"), origin: "https://evil.example" } }),
		e,
		fetch,
		auth,
	);
	assert.equal(r.status, 403);
	assert.deepEqual(links(e), []);
});

test("the Linear teams route lists the session workspace's teams and projects", async (t) => {
	const e = await env();
	fake(t);
	const r = await read(await api(e, "GET", "/linear/teams", await cookie(e, "org1")));
	assert.equal(r.org, "org1");
	assert.deepEqual(r.teams[0], { id: "t1", name: "Core", key: "COR", projects: [{ id: "p1", name: "App" }] });
	assert.deepEqual(await (await api(e, "GET", "/linear/teams", await cookie(e))).json(), { org: null, installed: false, teams: [] });
});

// ---------- setup pull request ----------

test("a 405 merge response is the step's error, with GitHub's message", async (t) => {
	const e = await env();
	fake(t);
	const r = await api(e, "POST", "/projects/o/r/setup-pr/merge", await cookie(e, "org1"), { number: 7 });
	assert.equal(r.status, 409);
	assert.match((await read(r)).error, /GitHub 405: Base branch was modified\./);
	assert.equal((await api(e, "POST", "/projects/o/r/setup-pr/merge", await cookie(e, "org1"), { number: "7" })).status, 400);
});

// ---------- the secret ----------

const SEALED = Buffer.alloc(60, 7).toString("base64");

test("the public key comes from GitHub with the App's token", async (t) => {
	const e = await env();
	const seen = fake(t);
	const r = await api(e, "GET", "/projects/o/r/secret-key", await cookie(e, "org1"));
	assert.deepEqual(await r.json(), { key: "cHVibGlj", key_id: "kid" });
	assert.equal(seen.find((s) => s.url.endsWith("/public-key"))?.auth, "Bearer ghs");
});

test("setting the secret forwards exactly {encrypted_value, key_id}, stores nothing and logs nothing of it", async (t) => {
	const e = await env();
	const seen = fake(t);
	const log = t.mock.method(console, "log", () => {});
	const error = t.mock.method(console, "error", () => {});
	const c = await cookie(e, "org1");
	const before = dump(e);
	const body = { name: "CLAUDE_CODE_OAUTH_TOKEN", encrypted_value: SEALED, key_id: "kid" };
	const r = await api(e, "PUT", "/projects/o/r/secret", c, body);
	assert.equal(r.status, 200);
	assert.deepEqual(await r.json(), { ok: true, name: "CLAUDE_CODE_OAUTH_TOKEN" });
	const put = seen.filter((s) => s.method === "PUT");
	assert.equal(put.length, 1);
	assert.equal(put[0]?.url, "https://api.github.com/repos/o/r/actions/secrets/CLAUDE_CODE_OAUTH_TOKEN");
	assert.equal(put[0]?.auth, "Bearer ghs");
	assert.deepEqual(sentJson({ body: String(put[0]?.body) }), { encrypted_value: SEALED, key_id: "kid" });
	assert.deepEqual(dump(e), before);

	// A GitHub failure and bad bodies are logged or answered without the value either.
	t.mock.restoreAll();
	const log2 = t.mock.method(console, "log", () => {});
	const error2 = t.mock.method(console, "error", () => {});
	fake(t, { secretPut: Response.json({ message: "Bad key" }, { status: 422 }) });
	clearManageCache();
	assert.equal((await api(e, "PUT", "/projects/o/r/secret", c, body)).status, 502);
	const bad = await api(e, "PUT", "/projects/o/r/secret", c, { ...body, name: "OTHER" });
	assert.equal(bad.status, 400);
	assert.doesNotMatch(await bad.text(), new RegExp(SEALED.slice(0, 20)));
	assert.deepEqual(dump(e), before);
	for (const m of [log, error, log2, error2])
		for (const call of m.mock.calls) {
			const line = call.arguments.map(String).join(" ");
			assert.doesNotMatch(line, new RegExp(SEALED.slice(0, 20)));
			assert.doesNotMatch(line, /encrypted_value/);
		}
});

test("the secret route accepts only the two names, base64, and a sealed box's length", async (t) => {
	const e = await env();
	const seen = fake(t);
	const c = await cookie(e, "org1");
	const ok = { name: "ANTHROPIC_API_KEY", encrypted_value: SEALED, key_id: "kid" };
	const status = async (b: unknown) => (await api(e, "PUT", "/projects/o/r/secret", c, b)).status;
	assert.equal(await status({ ...ok, name: "GITHUB_TOKEN" }), 400);
	assert.equal(await status({ ...ok, encrypted_value: "not base64!" }), 400);
	assert.equal(await status({ ...ok, encrypted_value: Buffer.alloc(47).toString("base64") }), 400);
	assert.equal(await status({ ...ok, key_id: "" }), 400);
	assert.equal(await status({ ...ok, value: "plain" }), 400);
	assert.equal(await status("nope"), 400);
	assert.equal(seen.filter((s) => s.method === "PUT").length, 0);
	assert.equal(await status(ok), 200);
	assert.equal(await status({ ...ok, encrypted_value: Buffer.alloc(48).toString("base64") }), 200);
});
