import assert from "node:assert/strict";
import { test } from "node:test";
import { activityFor } from "./activity.mjs";

test("stage results map to agent activities", () => {
	assert.equal(activityFor({ next: "wait", message: "Which?" }).type, "elicitation");
	assert.equal(activityFor({ failed: true, next: "wait", message: "boom" }).type, "error");
	assert.equal(activityFor({ next: "implement", message: "triaged" }).type, "thought");
	const r = activityFor({ next: "end", message: "Done.", outputs: { pr: "https://github.com/o/r/pull/3" } });
	assert.equal(r.type, "response");
	assert.match(r.body, /pull\/3/);
});
