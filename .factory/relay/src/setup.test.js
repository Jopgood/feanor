import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { saveWorkspace } from "./config.js";
import relay from "./index.js";
import { pointAt, sessionCookie } from "./setup.js";

function d1() {
	const db = new DatabaseSync(":memory:");
	for (const f of ["0001_init.sql", "0002_agent.sql"])
		db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
	const stmt = (sql, args = []) => ({
		bind: (...a) => stmt(sql, a),
		first: async () => db.prepare(sql).get(...args) ?? null,
		all: async () => ({ results: db.prepare(sql).all(...args).map((r) => ({ ...r })) }),
		run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
	});
	return { prepare: (sql) => stmt(sql), raw: db };
}

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = () => ({
	FEANOR_MODE: "hosted",
	DB: d1(),
	TOKEN_ENCRYPTION_KEY: "k",
	LINEAR_AGENT_WEBHOOK_SECRET: "whsec",
	GITHUB_WEBHOOK_SECRET: "hook",
	GITHUB_APP_ID: "123",
	GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
	GITHUB_APP_CLIENT_ID: "cid",
	GITHUB_APP_CLIENT_SECRET: "csec",
});

const TEAMS = { data: { teams: { nodes: [
	{ id: "t1", name: "Core", key: "COR", projects: { nodes: [{ id: "p1", name: "App" }] } },
	{ id: "t2", name: "Web", key: "WEB", projects: { nodes: [] } },
] } } };

async function ready(t) {
	const e = env();
	await saveWorkspace(e, "org1", "app1", { access_token: "lin_tok" });
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r'), (9, 'o/two')");
	t.mock.method(globalThis, "fetch", async (url) => {
		if (String(url).startsWith("https://api.linear.app/graphql")) return Response.json(TEAMS);
		throw new Error(`unexpected fetch ${url}`);
	});
	return e;
}
const cookie = (e, s = { org: "org1", inst: [9] }) => sessionCookie(e, s).split(";")[0];
const post = (e, path, fields, c = cookie(e)) =>
	relay.fetch(new Request(`https://x${path}`, { method: "POST", body: new URLSearchParams(fields), headers: { cookie: c } }), e);
const links = (e) => e.DB.raw.prepare("select linear_team_id t, linear_project_id p, repo from links order by t, p").all().map((r) => ({ ...r }));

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
	t.mock.method(globalThis, "fetch", async (url) =>
		String(url).includes("oauth/access_token") ? Response.json({ access_token: "u" })
			: Response.json({ installations: [{ id: 9 }] }));
	const ok = await relay.fetch(new Request("https://x/install/github?installation_id=9&code=c"), e);
	assert.equal(ok.status, 302);
	assert.equal(ok.headers.get("location"), "/setup");
	assert.match(ok.headers.get("set-cookie"), /feanor_session=/);
	assert.equal((await relay.fetch(new Request("https://x/install/github?installation_id=10&code=c"), e)).status, 403);
	assert.equal((await relay.fetch(new Request("https://x/install/github?installation_id=9"), e)).status, 400);
});

test("the template pull request writes only .factory/ and the workflow", async (t) => {
	const e = await ready(t);
	e.DB.raw.exec("INSERT INTO links VALUES ('org1','t1','','o/r')");
	// The App is also installed on the template repo, so reads are signed in.
	e.DB.raw.exec("INSERT INTO installations VALUES (5, 'jopgood/feanor')");
	const calls = [];
	const auth = [];
	const files = {
		".factory/factory.yaml": "name: F\nrepositories:\n  - owner: Jopgood\n    name: feanor\nagentDefaults:\n  model: sonnet\n",
		".factory/stages/spec.md": "spec",
		".factory/relay/src/index.js": "worker",
		".factory/runner/a.test.mjs": "test",
		".github/workflows/factory.yml": "wf",
		"README.md": "readme",
		"console/x.ts": "console",
	};
	const sha = (p) => `sha:${p}`;
	globalThis.fetch.mock.restore();
	t.mock.method(globalThis, "fetch", async (url, init = {}) => {
		const u = String(url);
		calls.push([init.method ?? "GET", u, init.body && JSON.parse(init.body)]);
		if (u.includes("/repos/Jopgood/feanor/")) auth.push(init.headers?.Authorization);
		if (u.startsWith("https://api.linear.app")) return Response.json(TEAMS);
		if (u.includes("/app/installations/5/")) return Response.json({ token: "ghs_template" });
		if (u.includes("/app/installations/")) return Response.json({ token: "ghs" });
		if (u.includes("/repos/Jopgood/feanor/git/trees/"))
			return Response.json({ tree: Object.keys(files).map((path) => ({ path, type: "blob", mode: "100644", sha: sha(path) })) });
		const blob = /git\/blobs\/sha:(.+)$/.exec(u);
		if (blob) return Response.json({ content: Buffer.from(files[blob[1]]).toString("base64") });
		if (u === "https://api.github.com/repos/o/r") return Response.json({ default_branch: "main" });
		if (u.endsWith("/git/ref/heads/main")) return Response.json({ object: { sha: "base" } });
		if (u.endsWith("/git/commits/base")) return Response.json({ tree: { sha: "basetree" } });
		if (u.endsWith("/git/trees")) return Response.json({ sha: "newtree" });
		if (u.endsWith("/git/commits")) return Response.json({ sha: "newcommit" });
		if (u.endsWith("/git/refs")) return Response.json({});
		if (u.endsWith("/pulls")) return Response.json({ html_url: "https://github.com/o/r/pull/1" });
		throw new Error(`unexpected fetch ${u}`);
	});
	const r = await post(e, "/setup/template", { repo: "o/r" });
	assert.equal(r.status, 302);
	assert.equal(r.headers.get("location"), "/setup?pr=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fpull%2F1");
	const tree = calls.find(([, u]) => u.endsWith("/git/trees"))[2];
	assert.deepEqual(tree.tree.map((x) => x.path), [".factory/factory.yaml", ".factory/stages/spec.md", ".github/workflows/factory.yml"]);
	assert.match(tree.tree[0].content, /- owner: o\n {4}name: r\n/);
	const pr = calls.find(([, u]) => u.endsWith("/pulls"))[2];
	assert.equal(pr.base, "main");
	assert.ok(auth.length > 1 && auth.every((a) => a === "Bearer ghs_template"));
	// Everything written goes to o/r, never anywhere else.
	assert.ok(calls.filter(([m]) => m === "POST").every(([, u]) => /\/app\/installations\/|\/repos\/o\/r\//.test(u)));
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
	const hook = (event, payload) => {
		const body = JSON.stringify(payload);
		return relay.fetch(new Request("https://x/github", { method: "POST", body, headers: {
			"x-github-event": event, "x-hub-signature-256": `sha256=${createHmac("sha256", "hook").update(body).digest("hex")}` } }), e);
	};
	await hook("installation_repositories", { installation: { id: 9 }, repositories_removed: [{ full_name: "o/two" }] });
	assert.deepEqual(links(e).map((l) => l.repo), ["o/r", "p/q"]);
	await hook("installation", { action: "deleted", installation: { id: 9 } });
	assert.deepEqual(links(e).map((l) => l.repo), ["p/q"]);
	assert.equal(e.DB.raw.prepare("select count(*) n from installations where github_installation_id = 9").get().n, 0);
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
