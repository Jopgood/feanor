// /setup is retired (specs/add-a-project.md, behavior 12): GET goes to the console's Add a project,
// a POST is 410, and nothing sets the old `feanor_session` cookie. The uninstall webhooks still
// delete the links that Add a project writes.
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { saveWorkspace } from "./config.ts";
import { consoleCookie, readConsoleSession } from "./console-auth.ts";
import relay from "./index.ts";
import { d1, mockFetch } from "./testing.ts";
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
	GITHUB_APP_SLUG: "feanor-app",
});

async function ready(): Promise<TestEnv> {
	const e = env();
	await saveWorkspace(e, "org1", "app1", { access_token: "lin_tok" });
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r'), (9, 'o/two')");
	return e;
}
const links = (e: TestEnv) => e.DB.raw.prepare("select linear_team_id t, linear_project_id p, repo from links order by t, p").all().map((r) => ({ ...r }));
/** An old setup cookie a browser may still send; it must be ignored, not read or renewed. */
const OLD = "feanor_session=eyJvcmciOiJvcmcxIiwiaW5zdCI6WzldfQ.sig";
const send = (e: TestEnv, method: string, path: string, body?: BodyInit) =>
	relay.fetch(new Request(`https://x${path}`, { method, body, headers: { cookie: OLD } }), e);

test("GET /setup and /setup/* redirect to Add a project, with no cookie", async () => {
	const e = await ready();
	for (const path of ["/setup", "/setup/", "/setup?pr=x", "/setup/link", "/setup/template"]) {
		const r = await send(e, "GET", path);
		assert.equal(r.status, 302, path);
		assert.equal(r.headers.get("location"), "/#/add", path);
		assert.equal(r.headers.get("set-cookie"), null, path);
	}
	assert.equal((await send(e, "HEAD", "/setup")).status, 302);
});

test("a POST to /setup or /setup/* is 410 and changes nothing", async () => {
	const e = await ready();
	for (const path of ["/setup", "/setup/link", "/setup/template"]) {
		const r = await send(e, "POST", path, new URLSearchParams({ team: "t1", project: "", repo: "o/r" }));
		assert.equal(r.status, 410, path);
		assert.match(await r.text(), /https:\/\/x\/#\/add/);
		assert.equal(r.headers.get("set-cookie"), null, path);
	}
	assert.deepEqual(links(e), []);
});

test("only /setup and paths under it are retired", async () => {
	// Without the ASSETS binding the console answers "ok"; /setupx is the console's, not /setup's.
	const r = await relay.fetch(new Request("https://x/setupx"), env());
	assert.equal(r.status, 200);
});

test("no install or sign-in path sets feanor_session", async () => {
	const e = env();
	const paths = [
		"/install/github",
		"/install/github?installation_id=9&setup_action=install&code=c",
		"/install/github?installation_id=9&setup_action=update",
		"/install/github?code=c&state=abc",
		"/install/github?setup_action=request",
		"/signin/github",
		"/setup",
	];
	for (const path of paths) {
		const r = await relay.fetch(new Request(`https://x${path}`, { headers: { cookie: OLD } }), e);
		assert.ok(!r.headers.getSetCookie().some((c) => c.startsWith("feanor_session=")), path);
	}
});

test("the Linear install ends at Add a project and connects the console session, not feanor_session", async (t) => {
	const e = env();
	mockFetch(t, async (url) =>
		url.includes("graphql") ? Response.json({ data: { organization: { id: "org1", name: "O" }, viewer: { id: "app1" } } })
			: Response.json({ access_token: "lin_tok" }));
	const session = (await consoleCookie(e, { login: "me", id: 1, token: "t" })).split(";")[0] ?? "";
	const r = await relay.fetch(new Request("https://x/install/linear/callback?code=c&state=s1", {
		headers: { cookie: `feanor_oauth=s1; ${session}; ${OLD}` },
	}), e);
	assert.equal(r.status, 302);
	assert.equal(r.headers.get("location"), "/#/add");
	const cookies = r.headers.getSetCookie();
	assert.ok(!cookies.some((c) => c.startsWith("feanor_session=")));
	const renewed = cookies.find((c) => c.startsWith("feanor_console="))?.split(";")[0] ?? "";
	assert.equal(readConsoleSession(e, new Request("https://x", { headers: { cookie: renewed } }))?.org, "org1");
	// Without a console session the install still ends at Add a project, and sets no cookie.
	const bare = await relay.fetch(new Request("https://x/install/linear/callback?code=c&state=s1", { headers: { cookie: "feanor_oauth=s1" } }), e);
	assert.equal(bare.headers.get("location"), "/#/add");
	assert.deepEqual(bare.headers.getSetCookie(), []);
});

test("uninstalling the GitHub App deletes the links for its repositories", async () => {
	const e = await ready();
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

test("uninstalling the Linear app deletes the token and the links", async () => {
	const e = await ready();
	await saveWorkspace(e, "org2", "app2", { access_token: "other" });
	e.DB.raw.exec("INSERT INTO links VALUES ('org1','t1','','o/r'), ('org1','t2','','o/two'), ('org2','t9','','o/r')");
	const body = JSON.stringify({ type: "OAuthApp", action: "revoked", organizationId: "org1", webhookTimestamp: Date.now() });
	const r = await relay.fetch(new Request("https://x/linear-agent", { method: "POST", body, headers: {
		"linear-signature": createHmac("sha256", "whsec").update(body).digest("hex") } }), e);
	assert.equal(r.status, 200);
	assert.deepEqual(e.DB.raw.prepare("select linear_org_id o from workspaces").all().map((x) => x.o), ["org2"]);
	assert.deepEqual(e.DB.raw.prepare("select linear_org_id o from links").all().map((x) => x.o), ["org2"]);
});
