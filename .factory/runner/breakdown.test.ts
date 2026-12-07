import assert from "node:assert/strict";
import { test } from "node:test";
import { createStepIssues } from "./sub-issues.ts";
import { createSubIssues } from "./run-stage.ts";
import type { FetchCall } from "./types/testing.ts";
import type { StepInput } from "./types/task.ts";

const authorization = (init?: RequestInit) => new Headers(init?.headers).get("Authorization");

const steps = [
	{ title: "Add the seams", description: "Ships isMention." },
	{ title: "Add the Linear app", description: "Ships agent sessions." },
];

test("createStepIssues posts the steps to the relay with an OIDC token", async () => {
	const env = {
		FEANOR_RELAY_URL: "https://r.example/",
		ACTIONS_ID_TOKEN_REQUEST_URL: "https://actions.example/t",
		ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req",
	};
	const seen: FetchCall[] = [];
	const fetchFn = async (url: string, init?: RequestInit) => {
		seen.push({ url, init });
		if (url.startsWith("https://actions.example")) return Response.json({ value: "oidc" });
		return Response.json([{ step: 1, title: "Add the seams", identifier: "JOP-40", url: "u" }]);
	};
	const r = await createStepIssues("uuid-37", steps, "specs/x.md", { env, fetchFn });
	assert.deepEqual(r, [{ step: 1, title: "Add the seams", identifier: "JOP-40", url: "u" }]);
	assert.equal(seen[0]?.url, "https://actions.example/t?audience=https%3A%2F%2Fr.example");
	assert.equal(seen[1]?.url, "https://r.example/runner/sub-issues");
	assert.equal(authorization(seen[1]?.init), "Bearer oidc");
	assert.deepEqual(JSON.parse(String(seen[1]?.init?.body)), { issue: "uuid-37", spec: "specs/x.md", steps });
});

test("createStepIssues throws on a relay refusal or without a relay", async () => {
	const env = { FEANOR_RELAY_URL: "https://r.example", ACTIONS_ID_TOKEN_REQUEST_URL: "https://a.example/t", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "x" };
	const fetchFn = async (url: string) => (url.startsWith("https://a.example") ? Response.json({ value: "t" }) : new Response("nope", { status: 403 }));
	await assert.rejects(createStepIssues("u", steps, undefined, { env, fetchFn }), /403/);
	await assert.rejects(createStepIssues("u", steps, undefined, { env: {} }), /FEANOR_RELAY_URL/);
});

test("createSubIssues files steps once, for Linear tasks with several steps", async () => {
	const calls: { id: string; n: number; spec: unknown }[] = [];
	const create = async (id: string, s: StepInput[], spec: unknown) => {
		calls.push({ id, n: s.length, spec });
		return s.map((x, i) => ({ step: i + 1, title: x.title, identifier: `JOP-${40 + i}` }));
	};
	const linearTask = { linear: "uuid-37" };
	const out = { steps, spec: "specs/feanor-app.md" };

	const made = await createSubIssues(linearTask, out, undefined, create);
	// The fake returns these objects, so the array holds them.
	assert.deepEqual((made as { identifier: string }[]).map((m) => m.identifier), ["JOP-40", "JOP-41"]);
	assert.deepEqual(calls, [{ id: "uuid-37", n: 2, spec: "specs/feanor-app.md" }]);

	// A rerun keeps what was made, and creates nothing new.
	assert.equal(await createSubIssues(linearTask, out, made, create), made);
	assert.equal(calls.length, 1);

	// No sub-issues for a GitHub-only task, one step, or steps without titles.
	assert.equal(await createSubIssues({}, out, undefined, create), undefined);
	assert.equal(await createSubIssues(linearTask, { steps: [steps[0]] }, undefined, create), undefined);
	assert.equal(await createSubIssues(linearTask, { steps: [{}, { title: " " }] }, undefined, create), undefined);
	assert.equal(calls.length, 1);
});

test("createSubIssues reports a Linear failure instead of throwing", async () => {
	const failing = async () => {
		throw new Error("rate limited");
	};
	const r = await createSubIssues({ linear: "u" }, { steps }, undefined, failing);
	assert.deepEqual(r, { error: "rate limited" });
});
