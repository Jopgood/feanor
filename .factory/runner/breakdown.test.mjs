import assert from "node:assert/strict";
import { test } from "node:test";
import { finishedTracking, stepIssueDescription } from "./linear-intake.mjs";
import { createSubIssues } from "./run-stage.mjs";

const parent = { identifier: "JOP-37", url: "https://linear.app/x/issue/JOP-37" };
const steps = [
	{ title: "Add the seams", description: "Ships isMention." },
	{ title: "Add the Linear app", description: "Ships agent sessions." },
];

test("stepIssueDescription names the parent, the step and the approved spec", () => {
	const d = stepIssueDescription(parent, steps[1], 1, 2, "specs/feanor-app.md");
	assert.match(d, /^Step 2 of 2 of JOP-37 \(https:\/\/linear\.app\/x\/issue\/JOP-37\)\./);
	assert.match(d, /The spec is approved: `specs\/feanor-app\.md`\./);
	assert.match(d, /needs no new spec/);
	assert.match(d, /Ships agent sessions\.$/);
});

test("createSubIssues files steps once, for Linear tasks with several steps", async () => {
	const calls = [];
	const create = async (id, s, spec) => {
		calls.push({ id, n: s.length, spec });
		return s.map((x, i) => ({ step: i + 1, title: x.title, identifier: `JOP-${40 + i}` }));
	};
	const linearTask = { linear: "uuid-37" };
	const out = { steps, spec: "specs/feanor-app.md" };

	const made = await createSubIssues(linearTask, out, undefined, create);
	assert.deepEqual(made.map((m) => m.identifier), ["JOP-40", "JOP-41"]);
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

test("finishedTracking closes this repo's tracking issues with GitHub's reason", () => {
	const at = (url) => ({ nodes: [{ url }] });
	const issues = [
		{ identifier: "JOP-37", state: { type: "completed" }, attachments: at("https://github.com/o/r/issues/31") },
		{ identifier: "JOP-40", state: { type: "canceled" }, attachments: at("https://github.com/o/r/issues/32") },
		{ identifier: "JOP-41", state: { type: "completed" }, attachments: at("https://github.com/o/other/issues/9") },
	];
	assert.deepEqual(finishedTracking(issues, "o/r"), [
		{ number: 31, identifier: "JOP-37", reason: "completed" },
		{ number: 32, identifier: "JOP-40", reason: "not_planned" },
	]);
});
