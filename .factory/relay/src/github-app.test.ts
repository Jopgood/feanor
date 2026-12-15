import assert from "node:assert/strict";
import { createHmac, createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { appJwt, githubAuth } from "./config.ts";
import { sendDispatch } from "./dispatch.ts";
import relay from "./index.ts";
import { d1, header, mockFetch, sentJson } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import { systemAccess } from "./data/access.ts";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
// GITHUB_TOKEN is not a binding the relay reads: set to show a personal token is never used.
const env = (): TestEnv & { GITHUB_TOKEN?: string } => ({
	DB: d1(),
	GITHUB_REPO: "o/r",
	GITHUB_WEBHOOK_SECRET: "hook",
	GITHUB_APP_ID: "123",
	GITHUB_APP_PRIVATE_KEY: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
});

const post = (e: TestEnv, event: string, payload: unknown, sig?: string) => {
	const body = JSON.stringify(payload);
	const signature = sig ?? `sha256=${createHmac("sha256", "hook").update(body).digest("hex")}`;
	return relay.fetch(
		new Request("https://x/github", { method: "POST", body, headers: { "x-hub-signature-256": signature, "x-github-event": event } }),
		e,
	);
};
const repos = (e: TestEnv) => e.DB.raw.prepare("select github_installation_id id, repo from installations order by repo").all().map((r) => ({ ...r }));

test("/github rejects bad or missing signatures", async () => {
	const e = env();
	const payload = { action: "created", installation: { id: 9 }, repositories: [{ full_name: "o/r" }] };
	assert.equal((await post(e, "installation", payload, "sha256=bad")).status, 401);
	assert.equal((await post(e, "installation", payload, "")).status, 401);
	assert.deepEqual(repos(e), []);
});

test("/github stores installs and repo changes, and uninstall deletes", async () => {
	const e = env();
	await post(e, "installation", { action: "created", installation: { id: 9 }, repositories: [{ full_name: "O/R" }, { full_name: "o/two" }] });
	assert.deepEqual(repos(e), [{ id: 9, repo: "o/r" }, { id: 9, repo: "o/two" }]);
	await post(e, "installation_repositories", {
		action: "added", installation: { id: 9 }, repositories_added: [{ full_name: "o/three" }], repositories_removed: [{ full_name: "o/two" }],
	});
	assert.deepEqual(repos(e).map((r) => r.repo), ["o/r", "o/three"]);
	await post(e, "installation", { action: "deleted", installation: { id: 9 } });
	assert.deepEqual(repos(e), []);
});

test("appJwt is a valid RS256 JWT for the App", async () => {
	const jwt = await appJwt(env(), 1_800_000_000_000);
	const [h = "", c = "", s = ""] = jwt.split(".");
	assert.equal(JSON.parse(Buffer.from(h, "base64url").toString()).alg, "RS256");
	const claims = JSON.parse(Buffer.from(c, "base64url").toString());
	assert.equal(claims.iss, "123");
	assert.ok(claims.exp - claims.iat <= 600);
	assert.ok(createVerify("RSA-SHA256").update(`${h}.${c}`).verify(createPublicKey(keys.privateKey), Buffer.from(s, "base64url")));
});

test("hosted dispatch uses an installation token, not a personal one", async (t) => {
	const e = env();
	e.GITHUB_TOKEN = "personal";
	e.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	const calls: { url: string; auth: string | undefined; body: unknown }[] = [];
	mockFetch(t, async (url, init) => {
		calls.push({ url, auth: header(init, "Authorization"), body: sentJson(init) });
		return url.includes("/access_tokens") ? Response.json({ token: "ghs_inst" }, { status: 201 }) : new Response(null, { status: 204 });
	});
	assert.equal((await sendDispatch(e, systemAccess("test"), "console-stop")).status, 204);
	assert.equal(calls[0]?.url, "https://api.github.com/app/installations/9/access_tokens");
	assert.match(calls[0]?.auth ?? "", /^Bearer ey/);
	assert.deepEqual(calls[0]?.body, { repositories: ["r"] });
	assert.equal(calls[1]?.url, "https://api.github.com/repos/o/r/dispatches");
	assert.equal(calls[1]?.auth, "Bearer ghs_inst");
	await sendDispatch(e, systemAccess("test"), "x", {}, "O/R");
	assert.equal(calls[3]?.url, "https://api.github.com/repos/O/R/dispatches");
});

test("hosted githubAuth fails when the App is not installed on the repo", async () => {
	await assert.rejects(githubAuth(env(), systemAccess("test"), "o/none"), /not installed/);
});
