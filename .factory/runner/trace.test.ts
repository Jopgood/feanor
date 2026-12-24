import assert from "node:assert/strict";
import { test } from "node:test";
import { StepRecord } from "./schemas/step.ts";
import { stepRecord } from "./trace.ts";
import type { Settings } from "./types/definition.ts";
import type { ClaudeRun } from "./types/task.ts";

const settings: Settings = { preset: "pipeline", worker: "builder", model: "opus", effort: "high", budget_usd: null };
const run = (over: Partial<ClaudeRun> = {}): ClaudeRun => ({
	text: "",
	cost: 1.25,
	failed: false,
	started_at: "2026-12-10T10:00:00.000Z",
	duration_ms: 61_000,
	...over,
});
const input = { issue: 126, linear: "lin-1", stage: "implement", runUrl: "https://github.com/o/r/actions/runs/1", settings };

test("stepRecord records the settings the run used, its cost and time, and the route taken", () => {
	const r = stepRecord({ ...input, run: run(), next: "handoff" });
	assert.deepEqual(r, {
		issue: 126,
		linear: "lin-1",
		stage: "implement",
		run_url: "https://github.com/o/r/actions/runs/1",
		preset: "pipeline",
		worker: "builder",
		model: "opus",
		effort: "high",
		budget_usd: null,
		cost_usd: 1.25,
		started_at: "2026-12-10T10:00:00.000Z",
		duration_ms: 61_000,
		result: "handoff",
		questions: 0,
	});
	// The relay parses what the runner sends with the same schema.
	assert.equal(StepRecord.safeParse(r).success, true);
});

test("stepRecord: a wait asks a question, a failed run doesn't, and a GitHub task has no Linear issue", () => {
	assert.equal(stepRecord({ ...input, run: run(), next: "wait" }).questions, 1);
	const failed = stepRecord({ ...input, linear: undefined, run: run({ failed: true }), next: "wait" });
	assert.equal(failed.result, "failed");
	assert.equal(failed.questions, 0);
	assert.equal(failed.linear, null);
});

test("stepRecord names the run's trace", () => {
	const id = "7f0c9a52-6f0e-4d0b-9f43-0d8a8f3f7a11";
	const r = stepRecord({ ...input, run: run({ trace: { id, dir: "/tmp" } }), next: "handoff" });
	assert.equal(r.trace_id, id);
	assert.equal(StepRecord.safeParse(r).success, true);
});
