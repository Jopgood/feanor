import assert from "node:assert/strict";
import { test } from "node:test";
import { causeText, relayUrl, report } from "./report.ts";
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

const relayEnv = {
	FEANOR_RELAY_URL: "https://r.example",
	ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.example/",
	ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req",
};

/** A network failure as Node's fetch throws it: TypeError "fetch failed" with the reason as its cause. */
const socketError = () => {
	const cause = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
	return new TypeError("fetch failed", { cause });
};

test("report retries a request that failed on the network, once", async () => {
	const calls: string[] = [];
	let failed = false;
	const fetchFn = async (url: string) => {
		calls.push(url);
		// The first post to the relay after a long run hits a stale connection.
		if (new URL(url).host === "r.example" && !failed) {
			failed = true;
			throw socketError();
		}
		return new URL(url).host === "token.example" ? Response.json({ value: "jwt" }) : new Response("ok");
	};
	await report("trace", { issue: 1 }, { env: relayEnv, fetchFn, retryDelayMs: 0 });
	assert.deepEqual(calls.map((u) => new URL(u).host), ["token.example", "r.example", "r.example"]);
});

test("the OIDC token request is retried too", async () => {
	let tries = 0;
	const fetchFn = async (url: string) => {
		if (new URL(url).host === "token.example" && tries++ === 0) throw socketError();
		return new URL(url).host === "token.example" ? Response.json({ value: "jwt" }) : new Response("ok");
	};
	await report("trace", {}, { env: relayEnv, fetchFn, retryDelayMs: 0 });
	assert.equal(tries, 2);
});

test("a second network failure names the host and the cause", async () => {
	const fetchFn = async (url: string) => {
		if (new URL(url).host === "r.example") throw socketError();
		return Response.json({ value: "jwt" });
	};
	await assert.rejects(report("trace", {}, { env: relayEnv, fetchFn, retryDelayMs: 0 }), /r\.example: fetch failed \(UND_ERR_SOCKET: other side closed\)/);
});

test("an error response is not retried", async () => {
	let posts = 0;
	const fetchFn = async (url: string) => {
		if (new URL(url).host === "token.example") return Response.json({ value: "jwt" });
		posts++;
		return new Response("nope", { status: 500 });
	};
	await assert.rejects(report("trace", {}, { env: relayEnv, fetchFn, retryDelayMs: 0 }), /relay \/runner\/trace: 500 nope/);
	assert.equal(posts, 1);
});

test("causeText adds the cause's code and message", () => {
	assert.equal(causeText(socketError()), "fetch failed (UND_ERR_SOCKET: other side closed)");
	assert.equal(causeText(new Error("plain")), "plain");
	assert.equal(causeText("text"), "text");
});
