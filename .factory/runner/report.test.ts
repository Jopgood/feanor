import assert from "node:assert/strict";
import { test } from "node:test";
import { relayUrl, report } from "./report.ts";
import type { FetchCall } from "./types/testing.ts";

test("relayUrl is empty when unset", () => {
	assert.equal(relayUrl({}), "");
	assert.equal(relayUrl({ FEANOR_RELAY_URL: "https://r.example/" }), "https://r.example");
});

test("report asks for an OIDC token for the relay origin and posts with it", async () => {
	const calls: FetchCall[] = [];
	const fetchFn = async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		return url.includes("token.example") ? Response.json({ value: "jwt" }) : new Response("ok");
	};
	const env = {
		FEANOR_RELAY_URL: "https://r.example/base",
		ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.example/?x=1",
		ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req",
	};
	await report("activity", { issue: 1 }, { env, fetchFn });
	assert.equal(calls[0]?.url, "https://token.example/?x=1&audience=https%3A%2F%2Fr.example");
	assert.equal(calls[1]?.url, "https://r.example/base/runner/activity");
	assert.equal(new Headers(calls[1]?.init?.headers).get("Authorization"), "Bearer jwt");
});

test("report fails clearly without id-token permission", async () => {
	await assert.rejects(report("message", {}, { env: { FEANOR_RELAY_URL: "https://r.example" } }), /id-token: write/);
});
