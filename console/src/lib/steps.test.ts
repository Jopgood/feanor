import assert from "node:assert/strict";
import { test } from "node:test";
import { resultLabel, stepTime, stepTotals, usd } from "./steps.ts";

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
