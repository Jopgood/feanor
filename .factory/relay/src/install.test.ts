// The install callbacks end at Add a project, and the uninstall webhooks delete the links it writes.
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { saveWorkspace } from "./integrations/linear/config.ts";
import { consoleCookie, readConsoleSession } from "./console-session.ts";
import relay from "./index.ts";
import { d1, mockFetch } from "./testing.ts";
import type { TestEnv } from "./testing.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = (): TestEnv => ({
	DB: d1(),
	TOKEN_ENCRYPTION_KEY: "k",
	LINEAR_CLIENT_ID: "lid",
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
test("the Linear install ends at Add a project and connects the console session", async (t) => {
	const e = env();
	mockFetch(t, async (url) =>
		url.includes("graphql") ? Response.json({ data: { organization: { id: "org1", name: "O" }, viewer: { id: "app1" } } })
			: Response.json({ access_token: "lin_tok" }));
	const session = (await consoleCookie(e, { login: "me", id: 1, token: "t" })).split(";")[0] ?? "";
	const r = await relay.fetch(new Request("https://x/install/linear/callback?code=c&state=s1", {
		headers: { cookie: `feanor_oauth=s1; ${session}` },
	}), e);
	assert.equal(r.status, 302);
	assert.equal(r.headers.get("location"), "/add");
	const cookies = r.headers.getSetCookie();
	const renewed = cookies.find((c) => c.startsWith("feanor_console="))?.split(";")[0] ?? "";
	assert.equal(readConsoleSession(e, new Request("https://x", { headers: { cookie: renewed } }))?.org, "org1");
	// Without a console session the install still ends at Add a project, and sets no cookie.
	const bare = await relay.fetch(new Request("https://x/install/linear/callback?code=c&state=s1", { headers: { cookie: "feanor_oauth=s1" } }), e);
	assert.equal(bare.headers.get("location"), "/add");
	assert.deepEqual(bare.headers.getSetCookie(), []);
});

test("the Linear install returns to the page that started it, and never to another site", async (t) => {
	const e = env();
	mockFetch(t, async (url) =>
		url.includes("graphql") ? Response.json({ data: { organization: { id: "org1", name: "O" }, viewer: { id: "app1" } } })
			: Response.json({ access_token: "lin_tok" }));
	const roundTrip = async (next: string) => {
		const start = await relay.fetch(new Request(`https://x/install/linear?next=${encodeURIComponent(next)}`), e);
		const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
		const cookie = start.headers.get("set-cookie")?.split(";")[0] ?? "";
		return (await relay.fetch(new Request(`https://x/install/linear/callback?code=c&state=${state}`, { headers: { cookie } }), e)).headers.get("location");
	};
	assert.equal(await roundTrip("/r/o/r/integrations"), "/r/o/r/integrations");
	for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example"]) assert.equal(await roundTrip(bad), "/add", bad);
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
