import assert from "node:assert/strict";
import { test } from "node:test";
import type { TaskStep } from "../data/steps.ts";
import type { TraceSummary } from "../data/traces.ts";
import { noTraceLabel, resultLabel, stepRows, stepTime, stepTotals, usd } from "./steps.ts";

test("stepTotals sums cost, time and questions over the steps", () => {
	const steps = [
		{ cost_usd: 0.5, duration_ms: 61_000, questions: 1 },
		{ cost_usd: 1.25, duration_ms: 120_000, questions: 0 },
	];
	assert.deepEqual(stepTotals(steps), { cost: 1.75, ms: 181_000, questions: 1 });
	assert.deepEqual(stepTotals([]), { cost: 0, ms: 0, questions: 0 });
});

test("stepTime and usd format a step's time and cost", () => {
	assert.equal(stepTime(61_000), "1m 1s");
	assert.equal(stepTime(200), "1s");
	assert.equal(stepTime(0), "0s");
	assert.equal(usd(1.5), "$1.50");
	assert.equal(usd(0.001), "<$0.01");
	assert.equal(usd(0), "$0.00");
});

test("resultLabel reads routes, waits, failures and gates", () => {
	assert.deepEqual(resultLabel("handoff"), { label: "→ handoff", tone: "grey" });
	assert.deepEqual(resultLabel("end"), { label: "Done", tone: "green" });
	assert.deepEqual(resultLabel("wait"), { label: "Waited", tone: "amber" });
	assert.deepEqual(resultLabel("failed"), { label: "Failed", tone: "red" });
	assert.deepEqual(resultLabel("gate:approval"), { label: "Gate: approval", tone: "amber" });
});

test("stepRows puts interrupted runs, which have no step, among the steps by when they started", () => {
	const step = (stage: string, started_at: string, id: string | null): TaskStep => ({
		stage, run_url: "", model: "opus", effort: null, cost_usd: 1, duration_ms: 1, result: "wait", questions: 0, started_at, trace: { id, status: id ? "stored" : "missing" },
	});
	const cutOff = (id: string, at: string): TraceSummary => ({
		id, issue: 9, run_id: "1", run_url: "", stage: "implement", model: "opus", status: "interrupted", started_at: Date.parse(at), duration_ms: 1, cost_usd: null,
	});
	const steps = [step("triage", "2026-12-01T10:00:00Z", null), step("implement", "2026-12-01T12:00:00Z", "t3")];
	const rows = stepRows({ steps, interruptedTraces: [cutOff("t2", "2026-12-01T11:00:00Z"), cutOff("t3", "2026-12-01T12:00:00Z")] });
	// A trace that a step already links to isn't listed twice.
	assert.deepEqual(rows.map((r) => (r.kind === "step" ? r.step.stage : `cut off ${r.trace.id}`)), ["triage", "cut off t2", "implement"]);
	assert.equal(stepRows({ steps: [], interruptedTraces: [cutOff("t2", "2026-12-01T11:00:00Z")] }).length, 1);
});

test("a step without a trace to open says why", () => {
	assert.deepEqual((["stored", "expired", "missing"] as const).map(noTraceLabel), [null, "Trace expired", "No trace"]);
});
