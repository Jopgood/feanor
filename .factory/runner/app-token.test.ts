import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureAppToken } from "./app-token.ts";
import { heldTokens } from "./trace-capture.ts";
import type { Env } from "./types/io.ts";

const authorization = (init?: RequestInit) => new Headers(init?.headers).get("Authorization");

test("ensureAppToken mints an App token, masks it, and mints again only once it is old", async () => {
	const calls: string[] = [];
	const fetchFn = async (url: string, init?: RequestInit) => {
		calls.push(url);
		if (url.includes("token?audience")) return Response.json({ value: "oidc" });
		assert.equal(authorization(init), "Bearer oidc");
		return Response.json({ token: `ghs_${calls.length}` });
	};
	const env: Env = {
		FEANOR_RELAY_URL: "https://relay.example/",
		ACTIONS_ID_TOKEN_REQUEST_URL: "https://actions.example/token",
		ACTIONS_ID_TOKEN_REQUEST_TOKEN: "t",
		GH_TOKEN: "github-token",
	};
	const logs: string[] = [];
	const opts = { env, fetchFn, log: (l: string) => logs.push(l), run: () => {} };
	assert.equal(await ensureAppToken({ ...opts, now: 1_000_000 }), true);
	assert.equal(env.GH_TOKEN, "ghs_2");
	assert.ok(logs.includes("::add-mask::ghs_2"));
	await ensureAppToken({ ...opts, now: 1_000_000 + 60_000 });
	assert.equal(calls.length, 2);
	await ensureAppToken({ ...opts, now: 1_000_000 + 31 * 60_000 });
	assert.equal(env.GH_TOKEN, "ghs_4");
	// Every token the run held is kept for redaction, the workflow's own included.
	const held = heldTokens("/nowhere");
	for (const t of ["github-token", "ghs_2", "ghs_4"]) assert.ok(held.includes(t), t);
});

test("ensureAppToken keeps the workflow's token when the relay can't mint one", async () => {
	const env: Env = { FEANOR_RELAY_URL: "https://relay.example", GH_TOKEN: "github-token" };
	const logs: string[] = [];
	assert.equal(await ensureAppToken({ env, fetchFn: async () => Response.json({}, { status: 500 }), log: (l: string) => logs.push(l) }), false);
	assert.equal(env.GH_TOKEN, "github-token");
	assert.match(logs[0] ?? "", /::warning::/);
	assert.equal(await ensureAppToken({ env: { GH_TOKEN: "x" } }), false);
});
