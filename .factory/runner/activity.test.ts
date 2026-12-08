import assert from "node:assert/strict";
import { test } from "node:test";
import { activityFor, MAX_LABEL, MAX_OPTIONS, selectOptions } from "./activity.ts";

test("stage results map to agent activities", () => {
	assert.equal(activityFor({ next: "wait", message: "Which?" }).type, "elicitation");
	assert.equal(activityFor({ failed: true, next: "wait", message: "boom" }).type, "error");
	assert.equal(activityFor({ next: "implement", message: "triaged" }).type, "thought");
	const r = activityFor({ next: "end", message: "Done.", outputs: { pr: "https://github.com/o/r/pull/3" } });
	assert.equal(r.type, "response");
	assert.match(r.body, /pull\/3/);
});

test("a waiting stage's options become the elicitation's choices", () => {
	const options = [
		{ label: "Go with the recommendations", reply: "go with the recommendations" },
		{ label: "Change one", reply: "  change the first default  " },
	];
	assert.deepEqual(activityFor({ next: "wait", message: "Which?", options }), {
		type: "elicitation",
		body: "Which?",
		options: [
			{ label: "Go with the recommendations", value: "go with the recommendations" },
			{ label: "Change one", value: "change the first default" },
		],
	});
	// No options, or options on a stage that doesn't wait: nothing changes.
	assert.deepEqual(activityFor({ next: "wait", message: "Which?" }), { type: "elicitation", body: "Which?" });
	assert.deepEqual(activityFor({ next: "wait", message: "Which?", options: [] }), { type: "elicitation", body: "Which?" });
	assert.equal(activityFor({ next: "end", message: "Done.", options }).options, undefined);
	assert.equal(activityFor({ failed: true, next: "wait", message: "boom", options }).options, undefined);
});

test("selectOptions trims, drops blanks and repeats, and caps", () => {
	const many = Array.from({ length: 8 }, (_, i) => ({ label: `L${i}`, reply: `r${i}` }));
	assert.equal(selectOptions(many).length, MAX_OPTIONS);
	assert.deepEqual(selectOptions([{ label: "", reply: "yes" }, { label: "Again", reply: "yes" }, { label: "Blank", reply: " " }]), [
		{ label: "yes", value: "yes" },
	]);
	const long = selectOptions([{ label: "x".repeat(200), reply: "y" }])[0];
	assert.equal(long?.label.length, MAX_LABEL + 1);
	assert.deepEqual(selectOptions(null), []);
});
