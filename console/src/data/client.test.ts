import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { z } from "zod";
import { ApiFailure, failure, get, projectApi, repoApi, send } from "./client.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

/** Answers every request with `body` and `status`, and records what was asked. */
function answer(body: unknown, status = 200) {
	const calls: { url: string; init: RequestInit | undefined }[] = [];
	globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		calls.push({ url: String(input), init });
		return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
	};
	return calls;
}

const Thing = z.looseObject({ n: z.number() });

test("a response that parses comes back typed, with its other fields kept", async () => {
	answer({ n: 1, extra: "kept" });
	assert.deepEqual(await get("/api/thing", Thing), { n: 1, extra: "kept" });
});

test("a response that doesn't parse becomes an ApiFailure naming the path and the field", async () => {
	answer({ n: "one" });
	await assert.rejects(get("/api/thing", Thing), (e: unknown) => {
		assert.ok(e instanceof ApiFailure);
		assert.equal(e.kind, "api");
		assert.match(e.message, /\/api\/thing/);
		assert.match(e.message, /at n/);
		return true;
	});
});

test("an error answer becomes an ApiFailure with its status, text and body", async () => {
	answer({ error: "Not found.", linkedTo: "a/b" }, 404);
	await assert.rejects(send("PUT", "/api/thing", Thing, { x: 1 }), (e: unknown) => {
		assert.ok(e instanceof ApiFailure);
		assert.equal(e.status, 404);
		assert.equal(e.message, "Not found.");
		assert.equal(e.body?.linkedTo, "a/b");
		return true;
	});
	answer("not json", 500);
	await assert.rejects(get("/api/thing", Thing), { message: "The API answered 500." });
});

test("no answer is an offline ApiFailure", async () => {
	globalThis.fetch = async () => {
		throw new TypeError("network");
	};
	await assert.rejects(get("/api/thing", Thing), (e: unknown) => e instanceof ApiFailure && e.kind === "offline");
});

test("send posts JSON", async () => {
	const calls = answer({ n: 2 });
	await send("POST", "/api/thing", Thing, { text: "hi" });
	assert.equal(calls[0]?.init?.method, "POST");
	assert.equal(calls[0]?.init?.body, '{"text":"hi"}');
});

test("failure keeps an ApiFailure and wraps anything else", () => {
	const f = new ApiFailure("offline", "x");
	assert.equal(failure(f), f);
	assert.equal(failure(null), null);
	assert.equal(failure(new Error("boom"))?.message, "boom");
	assert.equal(failure(new Error("boom"))?.kind, "api");
});

test("the path helpers encode the owner and name", () => {
	assert.equal(repoApi("Jopgood/feanor", "tasks", 9, "pr"), "/api/repos/Jopgood/feanor/tasks/9/pr");
	assert.equal(repoApi("a b/c?d", "runs"), "/api/repos/a%20b/c%3Fd/runs");
	assert.equal(projectApi("Jopgood/feanor", "setup-pr", "merge"), "/api/projects/Jopgood/feanor/setup-pr/merge");
	assert.equal(projectApi("Jopgood/feanor"), "/api/projects/Jopgood/feanor");
});
