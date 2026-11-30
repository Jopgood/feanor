import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync, createSign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { saveWorkspace } from "./config.js";
import relay from "./index.js";
import { verifyOidc } from "./runner.js";

function d1() {
	const db = new DatabaseSync(":memory:");
	for (const f of ["0001_init.sql", "0002_agent.sql"])
		db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
	const stmt = (sql, args = []) => ({
		bind: (...a) => stmt(sql, a),
		first: async () => db.prepare(sql).get(...args) ?? null,
		all: async () => ({ results: db.prepare(sql).all(...args) }),
		run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
	});
	return { prepare: (sql) => stmt(sql), raw: db };
}

const ORIGIN = "https://relay.example";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwkPub = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(over = {}, key = privateKey) {
	const now = Math.floor(Date.now() / 1000);
	const claims = { iss: "https://token.actions.githubusercontent.com", aud: ORIGIN, repository: "o/r", iat: now, exp: now + 300, ...over };
	const input = `${b64({ alg: "RS256", kid: "k1", typ: "JWT" })}.${b64(claims)}`;
	return `${input}.${createSign("RSA-SHA256").update(input).sign(key).toString("base64url")}`;
}

async function setup(t) {
	const env = { FEANOR_MODE: "hosted", DB: d1(), TOKEN_ENCRYPTION_KEY: "k" };
	await saveWorkspace(env, "org1", "app-user", { access_token: "lin_tok" });
	env.DB.raw.exec("INSERT INTO sessions VALUES ('lin-issue', 'o/r', 7, 'sess1')");
	const linear = [];
	t.mock.method(globalThis, "fetch", async (url, init) => {
		if (String(url).includes("/.well-known/jwks")) return Response.json({ keys: [jwkPub] });
		linear.push(JSON.parse(init.body));
		return Response.json({ data: { ok: true } });
	});
	return { env, linear };
}

const post = (env, route, body, tok) =>
	relay.fetch(
		new Request(`${ORIGIN}/runner/${route}`, {
			method: "POST",
			headers: tok === undefined ? {} : { authorization: `Bearer ${tok}` },
			body: JSON.stringify(body),
		}),
		env,
	);

test("/runner rejects missing, expired, wrong-audience, forged and wrong-repository tokens", async (t) => {
	const { env, linear } = await setup(t);
	const body = { issue: 7, type: "thought", body: "hi" };
	assert.equal((await post(env, "activity", body)).status, 401);
	assert.equal((await post(env, "activity", body, "junk")).status, 401);
	const past = Math.floor(Date.now() / 1000) - 10;
	assert.equal((await post(env, "activity", body, token({ exp: past }))).status, 401);
	assert.equal((await post(env, "activity", body, token({ aud: "https://evil.example" }))).status, 401);
	assert.equal((await post(env, "activity", body, token({ iss: "https://evil.example" }))).status, 401);
	const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
	assert.equal((await post(env, "activity", body, token({}, other.privateKey))).status, 401);
	// A valid token for another repository finds no session for issue 7.
	assert.equal((await post(env, "activity", body, token({ repository: "o/other" }))).status, 404);
	assert.equal(linear.length, 0);
});

test("a valid token posts to the right agent session", async (t) => {
	const { env, linear } = await setup(t);
	let r = await post(env, "activity", { issue: 7, type: "response", body: "done" }, token({ repository: "O/R" }));
	assert.equal(r.status, 200);
	assert.deepEqual(linear[0].variables.i, { agentSessionId: "sess1", content: { type: "response", body: "done" } });

	r = await post(env, "state", { issue: 7, stage: "triage", status: "running" }, token());
	assert.equal(r.status, 200);
	assert.equal(linear[1].variables.i.content.type, "thought");

	r = await post(env, "message", { issue: 7, text: "hello", thread: "c1" }, token());
	assert.equal(r.status, 200);
	assert.deepEqual(linear[2].variables.i, { issueId: "lin-issue", body: "hello", parentId: "c1" });
});

test("/runner validates the payload and is off in single mode", async (t) => {
	const { env } = await setup(t);
	assert.equal((await post(env, "activity", { issue: 7, type: "bogus", body: "x" }, token())).status, 400);
	assert.equal((await post(env, "nope", { issue: 7 }, token())).status, 404);
	assert.equal((await post({ ...env, FEANOR_MODE: "single" }, "activity", { issue: 7, type: "thought", body: "x" }, token())).status, 404);
});

test("verifyOidc rejects a token that is not yet valid", async (t) => {
	await setup(t);
	const nbf = Math.floor(Date.now() / 1000) + 3600;
	assert.equal(await verifyOidc(token({ nbf }), ORIGIN), null);
	assert.equal((await verifyOidc(token(), ORIGIN)).repository, "o/r");
});
