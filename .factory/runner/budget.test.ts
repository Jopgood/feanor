import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetGate, taskSpend } from "./budget.ts";
import type { StepRecord } from "./schemas/step.ts";
import type { TaskState } from "./schemas/state.ts";
import type { FetchCall } from "./types/testing.ts";

const step = (stage: string, cost: number, run_url = "https://run/1"): StepRecord => ({
	issue: 7,
	linear: null,
	stage,
	run_url,
	preset: "pipeline",
	worker: "builder",
	model: "opus",
	effort: null,
	budget_usd: 10,
	cost_usd: cost,
	started_at: "2026-12-10T10:00:00.000Z",
	duration_ms: 1000,
	result: "wait",
	questions: 0,
});

const runs = [{ url: "https://run/1", stage: "triage" }, { url: "https://run/2", stage: "implement" }];

test("taskSpend sums this task's records and takes the stage's highest earlier cost as the estimate", () => {
	const steps = [step("triage", 0.5), step("implement", 2), step("implement", 3.5, "https://run/2"), step("implement", 9, "https://run/old-task")];
	assert.deepEqual(taskSpend(steps, runs, "implement"), { spent: 6, estimate: 3.5 });
	assert.deepEqual(taskSpend(steps, runs, "handoff"), { spent: 6, estimate: 0 });
	assert.deepEqual(taskSpend([], runs, "implement"), { spent: 0, estimate: 0 });
	// Older state keeps runs as plain URLs.
	assert.deepEqual(taskSpend(steps, ["https://run/2"], "implement"), { spent: 3.5, estimate: 3.5 });
});

const ENV = {
	FEANOR_RELAY_URL: "https://relay.example",
	ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.example/",
	ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req",
};

/** A fake relay: `/runner/steps` serves `steps` and `raised`, and other routes record their bodies. */
function relay(steps: StepRecord[], raised: number | null = null, calls: FetchCall[] = []) {
	const fetchFn = async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		if (url.startsWith("https://token.example")) return Response.json({ value: "jwt" });
		if (url.includes("/runner/steps")) return Response.json({ steps, budget_usd: raised });
		return new Response("ok");
	};
	return { env: ENV, fetchFn };
}

const waited = (reply?: string): Pick<TaskState, "thread" | "runs" | "cost_usd"> => ({
	runs,
	cost_usd: 0,
	thread: [{ from: "factory/implement", text: "Over budget." }, ...(reply ? [{ from: "requester", text: `Jo (in Linear): ${reply}` }] : [])],
});

test("budgetGate passes with no budget, and without reading anything", async () => {
	const calls: FetchCall[] = [];
	const g = await budgetGate({ issue: 7, stage: "implement", state: waited(), budget: null, viaRelay: true, relay: relay([], null, calls) });
	assert.equal(g.stop, null);
	assert.equal(g.check.budget, null);
	assert.equal(calls.length, 0);
});

test("budgetGate stops before a run when the cost so far plus the estimate would go over", async () => {
	const calls: FetchCall[] = [];
	const steps = [step("triage", 1), step("implement", 3)];
	const g = await budgetGate({ issue: 7, stage: "implement", state: { runs, cost_usd: 4, thread: [] }, budget: 5, viaRelay: true, relay: relay(steps, null, calls) });
	assert.deepEqual(g.check, { spent: 4, estimate: 3, budget: 5 });
	assert.equal(g.stop?.end, false);
	assert.match(g.stop?.message ?? "", /Spent so far: \$4\.00 of \$5\.00/);
	assert.deepEqual(g.stop?.options?.map((o) => o.reply), ["raise the budget to $11", "stop"]);
	assert.equal(calls[1]?.url, "https://relay.example/runner/steps?issue=7");
	assert.equal(new Headers(calls[1]?.init?.headers).get("Authorization"), "Bearer jwt");
	// Under the budget, the stage runs.
	const ok = await budgetGate({ issue: 7, stage: "triage", state: { runs, cost_usd: 4 }, budget: 6, viaRelay: true, relay: relay(steps) });
	assert.equal(ok.stop, null);
	assert.deepEqual(ok.check, { spent: 4, estimate: 1, budget: 6 });
});

test("budgetGate applies a stored raise, and never counts less than the state's running total", async () => {
	const steps = [step("implement", 3)];
	const g = await budgetGate({ issue: 7, stage: "implement", state: { runs, cost_usd: 3 }, budget: 5, viaRelay: true, relay: relay(steps, 12) });
	assert.equal(g.stop, null);
	assert.equal(g.check.budget, 12);
	// A trace that failed to post: the state's total is higher than the records'.
	const h = await budgetGate({ issue: 7, stage: "triage", state: { runs, cost_usd: 6 }, budget: 5, viaRelay: true, relay: relay(steps) });
	assert.equal(h.check.spent, 6);
	assert.ok(h.stop);
});

test("a raise reply above the spend is stored through /runner/budget and lets the stage run", async () => {
	const calls: FetchCall[] = [];
	const g = await budgetGate({ issue: 7, stage: "implement", state: waited("Raise the budget to $20.50"), budget: 5, viaRelay: true, relay: relay([step("implement", 4)], null, calls) });
	assert.equal(g.stop, null);
	assert.deepEqual(g.check, { spent: 4, estimate: 4, budget: 20.5 });
	const post = calls.find((c) => c.url.endsWith("/runner/budget"));
	assert.equal(post?.init?.method, "POST");
	assert.deepEqual(JSON.parse(String(post?.init?.body)), { issue: 7, budget_usd: 20.5 });
});

test("a raise not above the spend, or any other reply, asks again and leaves the budget", async () => {
	const calls: FetchCall[] = [];
	const low = await budgetGate({ issue: 7, stage: "implement", state: waited("raise the budget to $3"), budget: 5, viaRelay: true, relay: relay([step("implement", 4)], null, calls) });
	assert.equal(low.stop?.end, false);
	assert.match(low.stop?.message ?? "", /^\$3 isn't above the \$4\.00 spent/);
	const other = await budgetGate({ issue: 7, stage: "implement", state: waited("just keep going"), budget: 5, viaRelay: true, relay: relay([step("implement", 4)], null, calls) });
	assert.equal(other.stop?.end, false);
	assert.match(other.stop?.message ?? "", /^`implement` didn't start/);
	assert.equal(calls.filter((c) => c.url.endsWith("/runner/budget")).length, 0);
});

test("a raise already stored is not taken again, so the stage asks once more instead of looping", async () => {
	const g = await budgetGate({ issue: 7, stage: "implement", state: waited("raise the budget to $6"), budget: 5, viaRelay: true, relay: relay([step("implement", 4), step("implement", 1.5)], 6) });
	assert.equal(g.check.budget, 6);
	assert.equal(g.stop?.end, false);
	assert.match(g.stop?.message ?? "", /didn't start/);
});

test("a stop reply stops the task", async () => {
	const g = await budgetGate({ issue: 7, stage: "implement", state: waited("Stop"), budget: 5, viaRelay: true, relay: relay([step("implement", 4)]) });
	assert.equal(g.stop?.end, true);
	assert.match(g.stop?.message ?? "", /Stopped before `implement`, at \$4\.00 of a \$5\.00 budget/);
});

test("without a relay, the budget uses the state's cost and a $0 estimate, and a raise lasts for the job", async () => {
	const calls: FetchCall[] = [];
	const under = await budgetGate({ issue: 7, stage: "implement", state: { runs, cost_usd: 4.99 }, budget: 5, viaRelay: false, relay: relay([step("implement", 4)], null, calls) });
	assert.equal(under.stop, null);
	assert.deepEqual(under.check, { spent: 4.99, estimate: 0, budget: 5 });
	const over = await budgetGate({ issue: 7, stage: "implement", state: { ...waited(), cost_usd: 5 }, budget: 5, viaRelay: false });
	assert.ok(over.stop);
	const raised = await budgetGate({ issue: 7, stage: "implement", state: { ...waited("raise the budget to $8"), cost_usd: 5 }, budget: 5, viaRelay: false });
	assert.equal(raised.stop, null);
	assert.equal(raised.check.budget, 8);
	assert.equal(calls.length, 0);
});

test("a relay that can't be read falls back to the state's cost, with a warning", async () => {
	const logs: string[] = [];
	const fetchFn = async (url: string) => (url.startsWith("https://token.example") ? Response.json({ value: "jwt" }) : new Response("down", { status: 502 }));
	const g = await budgetGate({ issue: 7, stage: "implement", state: { runs, cost_usd: 2 }, budget: 5, viaRelay: true, relay: { env: ENV, fetchFn }, warn: (l) => logs.push(l) });
	assert.equal(g.stop, null);
	assert.deepEqual(g.check, { spent: 2, estimate: 0, budget: 5 });
	assert.match(logs[0] ?? "", /relay \/runner\/steps: 502/);
});
