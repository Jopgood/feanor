import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunRow } from "../data/runs.ts";
import { outcomeSeries, statusCounts } from "./charts.ts";

const run = (id: number, status: RunRow["status"], min: number): RunRow => ({
	id,
	url: "",
	status,
	issue: null,
	event: "x",
	stage: null,
	startedAt: new Date(Date.UTC(2026, 10, 28, 12, min)).toISOString(),
	durationSec: id,
});

test("statusCounts: empty, and mixed statuses", () => {
	assert.deepEqual(statusCounts([]), { waiting: 0, running: 0, failed: 0, done: 0 });
	const tasks = ["waiting", "done", "failed", "done", "running", "done"].map((status) => ({ status }) as never);
	assert.deepEqual(statusCounts(tasks), { waiting: 1, running: 1, failed: 1, done: 3 });
});

test("outcomeSeries: empty", () => {
	assert.deepEqual(outcomeSeries([]), []);
});

test("outcomeSeries: fewer than 50 runs, oldest first, mixed statuses", () => {
	// The API lists newest first; the chart reads left to right in run order.
	const s = outcomeSeries([run(3, "failed", 30), run(2, "success", 20), run(1, "cancelled", 10)]);
	assert.deepEqual(s.map((p) => [p.n, p.id, p.status]), [[1, 1, "cancelled"], [2, 2, "success"], [3, 3, "failed"]]);
});

test("outcomeSeries: keeps only the last 50", () => {
	const runs = Array.from({ length: 60 }, (_, i) => run(i + 1, i % 2 ? "success" : "failed", i));
	const s = outcomeSeries(runs.reverse());
	assert.equal(s.length, 50);
	assert.equal(s[0].id, 11);
	assert.equal(s[49].id, 60);
	assert.equal(s[0].n, 1);
});
