import assert from "node:assert/strict";
import { test } from "node:test";
import { trackingIssue } from "./origin.ts";
import { createSubIssues } from "./run-stage.ts";
import type { TaskOrigin } from "./schemas/state.ts";
import { createStepIssues } from "./sub-issues.ts";
import type { FetchCall } from "./types/testing.ts";
import type { CreateStepIssues } from "./types/task.ts";

const linear: TaskOrigin = { integration: "linear", displayName: "Linear", can: { converse: true, reread: true, steps: true }, ref: "uuid-37", session: "s" };
const console_: TaskOrigin = { integration: "console", displayName: "Console", can: { converse: true, steps: false }, ref: "o/r#7" };
const env = { FEANOR_RELAY_URL: "https://r.example/", ACTIONS_ID_TOKEN_REQUEST_URL: "https://actions.example/t", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req" };

const steps = [
	{ title: "Add the seams", description: "Ships isMention." },
	{ title: "Add the Linear app", description: "Ships agent sessions." },
];

/** A relay that answers each path with `answers`, and the requests it got. */
function relay(answers: Record<string, () => Response>) {
	const seen: FetchCall[] = [];
	const fetchFn = async (url: string, init?: RequestInit) => {
		if (url.startsWith("https://actions.example")) return Response.json({ value: "oidc" });
		seen.push({ url, init });
		return answers[new URL(url).pathname]?.() ?? new Response("not found", { status: 404 });
	};
	return { seen, options: { env, fetchFn } };
}
const body = (call: FetchCall | undefined): unknown => JSON.parse(String(call?.init?.body));

test("createStepIssues posts the task's steps to the relay with an OIDC token, whatever the origin", async () => {
	const made = { step: 1, title: "Add the seams", identifier: "#20", url: "u", issue: 20 };
	const { seen, options } = relay({ "/runner/steps": () => Response.json({ steps: [made], console: "https://r.example/r/o/r/tasks/7", mirror_error: "Linear: no" }) });
	for (const origin of [linear, console_, trackingIssue(7), undefined])
		assert.deepEqual(await createStepIssues({ issue: 7, ...(origin && { origin }) }, steps, "specs/x.md", options), { sub_issues: [made], steps_url: "https://r.example/r/o/r/tasks/7", mirror_error: "Linear: no" });
	assert.equal(new Headers(seen[0]?.init?.headers).get("Authorization"), "Bearer oidc");
	assert.deepEqual(body(seen[0]), { issue: 7, spec: "specs/x.md", steps });
	assert.equal(seen.length, 4);
});

test("a relay from before POST /runner/steps still makes the sub-issues, where the origin can hold them", async () => {
	const made = { step: 1, title: "Add the seams", identifier: "JOP-40", url: "u" };
	const old = () => relay({ "/runner/steps": () => new Response("method not allowed", { status: 405 }), "/runner/sub-issues": () => Response.json([made]) });
	const { seen, options } = old();
	assert.deepEqual(await createStepIssues({ issue: 7, origin: linear }, steps, "specs/x.md", options), { sub_issues: [made] });
	assert.deepEqual(body(seen[1]), { integration: "linear", issue: "uuid-37", spec: "specs/x.md", steps });
	await assert.rejects(createStepIssues({ issue: 7, origin: console_ }, steps, undefined, old().options), /405/);
});

test("createStepIssues throws on a relay refusal or without a relay", async () => {
	const { options } = relay({ "/runner/steps": () => new Response("nope", { status: 403 }) });
	await assert.rejects(createStepIssues({ issue: 7, origin: linear }, steps, undefined, options), /403/);
	await assert.rejects(createStepIssues({ issue: 7, origin: linear }, steps, undefined, { env: {} }), /FEANOR_RELAY_URL/);
});

test("createSubIssues creates a task's steps once, for every origin", async () => {
	const calls: { issue: unknown; n: number; spec: unknown }[] = [];
	let mirror_error: string | undefined;
	const create: CreateStepIssues = async ({ issue }, s, spec) => {
		calls.push({ issue, n: s.length, spec });
		return { sub_issues: s.map((x, i) => ({ step: i + 1, title: x.title, identifier: `#${20 + i}` })), steps_url: "u", ...(mirror_error && { mirror_error }) };
	};
	const out = { steps, spec: "specs/feanor-app.md" };
	for (const origin of [linear, console_, trackingIssue(7)]) assert.equal((await createSubIssues({ issue: 7, origin }, out, undefined, create)).steps_url, "u");
	assert.deepEqual(calls[0], { issue: 7, n: 2, spec: "specs/feanor-app.md" });
	assert.equal(calls.length, 3);

	// A rerun keeps what was made, and creates nothing new, unless a mirror is missing.
	const task = { issue: 7, origin: linear };
	mirror_error = "Linear: down";
	const made = await createSubIssues(task, out, undefined, create);
	mirror_error = undefined;
	const whole = await createSubIssues(task, out, made, create);
	assert.equal(whole.mirror_error, undefined);
	assert.equal(calls.length, 5);
	assert.deepEqual(await createSubIssues(task, out, { ...whole, spec: "old" }, create), whole);
	// One step, or steps without titles, are no steps.
	assert.deepEqual(await createSubIssues(task, { steps: [steps[0]] }, undefined, create), {});
	assert.deepEqual(await createSubIssues(task, { steps: [{}, { title: " " }] }, undefined, create), {});
	assert.equal(calls.length, 5);
});

test("createSubIssues reports a failure instead of throwing, and tries again after one", async () => {
	const failing: CreateStepIssues = async () => {
		throw new Error("rate limited");
	};
	const failed = await createSubIssues({ issue: 7, origin: linear }, { steps }, undefined, failing);
	assert.deepEqual(failed, { sub_issues: { error: "rate limited" } });
	const made = { sub_issues: [{ step: 1, title: "a", identifier: "#20" }], mirror_error: "Linear: down" };
	assert.deepEqual(await createSubIssues({ issue: 7, origin: linear }, { steps }, failed, async () => made), made);
	assert.deepEqual(await createSubIssues({ issue: 7, origin: linear }, { steps }, made, failing), made, "what was made is kept");
});
