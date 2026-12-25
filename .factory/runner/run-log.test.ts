import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { budgetBlocked, logRun, rememberTask, reportRunEnd, runStarted, stageFinished, stageStarted } from "./run-log.ts";
import type { RunLogEntry } from "./types/run-log.ts";
import type { FetchCall } from "./types/testing.ts";

const relayEnv = {
	FEANOR_RELAY_URL: "https://r.example",
	ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.example/",
	ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req",
};

/** A relay that answers the relay posts with `status`, recording them. */
function relay(status = 200) {
	const calls: FetchCall[] = [];
	const fetchFn = async (url: string, init?: RequestInit) => {
		if (new URL(url).host === "token.example") return Response.json({ value: "jwt" });
		calls.push({ url, init });
		return new Response(status === 200 ? "ok" : "no", { status });
	};
	const posted = (): RunLogEntry[] => calls.map((c) => JSON.parse(String(c.init?.body)));
	return { calls, fetchFn, posted };
}

test("the runner's rows: run.started, stage.started, stage.finished, gate.blocked and budget.blocked", () => {
	assert.deepEqual(runStarted(7, "linear-agent"), { kind: "run.started", issue: 7, data: { event: "linear-agent" } });
	// A name that isn't a plain word stays out of the row.
	assert.deepEqual(runStarted(7, "two words"), { kind: "run.started", issue: 7, data: {} });
	assert.deepEqual(stageStarted(7, "implement", "opus"), { kind: "stage.started", issue: 7, stage: "implement", data: { model: "opus" } });
	assert.deepEqual(stageFinished(7, "implement", { failed: false, duration_ms: 1234.4, cost: 0.5 }, "handoff", "opus"), [
		{ kind: "stage.finished", issue: 7, stage: "implement", failed: false, duration_ms: 1234, cost_usd: 0.5, data: { result: "handoff", model: "opus" } },
	]);
	const gated = stageFinished(7, "spec", { failed: false, duration_ms: 10, cost: 1 }, "wait", "opus", "approval");
	assert.deepEqual(gated.map((r) => r.kind), ["stage.finished", "gate.blocked"]);
	assert.deepEqual(gated[1], { kind: "gate.blocked", issue: 7, stage: "spec", data: { gate: "approval" } });
	assert.equal(stageFinished(7, "x", { failed: true, duration_ms: 1, cost: 0 }, "wait")[0]?.failed, true);
	assert.deepEqual(budgetBlocked(7, "implement", { spent: 4.5, budget: 5 }), {
		kind: "budget.blocked", issue: 7, stage: "implement", data: { budget_usd: 5, spent_usd: 4.5 },
	});
});

test("logRun posts the row to /runner/activity with the OIDC token", async () => {
	const r = relay();
	assert.equal(await logRun(runStarted(7, "issues"), { env: relayEnv, fetchFn: r.fetchFn }), true);
	assert.equal(r.calls[0]?.url, "https://r.example/runner/activity");
	assert.equal(new Headers(r.calls[0]?.init?.headers).get("Authorization"), "Bearer jwt");
	assert.ok(r.calls[0]?.init?.signal, "the post has a time limit");
	assert.deepEqual(r.posted(), [runStarted(7, "issues")]);
});

test("a relay failure never fails the run: logRun warns and returns false", async () => {
	const warnings: string[] = [];
	const warn = (l: string) => void warnings.push(l);
	assert.equal(await logRun(stageStarted(7, "spec"), { env: relayEnv, fetchFn: relay(500).fetchFn, warn }), false);
	const down = async (): Promise<Response> => {
		throw new TypeError("fetch failed");
	};
	assert.equal(await logRun(stageStarted(7, "spec"), { env: relayEnv, fetchFn: down, warn, retryDelayMs: 0 }), false);
	assert.equal(warnings.length, 2);
	assert.match(warnings[0] ?? "", /^::warning::Logging stage\.started to the relay failed: relay \/runner\/activity: 500/);
	// Without a relay there is nothing to post to.
	let called = false;
	const never = async (): Promise<Response> => {
		called = true;
		return new Response("ok");
	};
	assert.equal(await logRun(runStarted(7), { env: {}, fetchFn: never }), false);
	assert.equal(called, false);
});

test("a post that hangs is given up after its time limit", async () => {
	const hang = (url: string, init?: RequestInit) =>
		new URL(url).host === "token.example"
			? Promise.resolve(Response.json({ value: "jwt" }))
			: new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
	const warnings: string[] = [];
	// AbortSignal.timeout doesn't hold the event loop open; a real hung socket would.
	const open = setTimeout(() => {}, 5_000);
	const ok = await logRun(runStarted(7), { env: relayEnv, fetchFn: hang, warn: (l) => void warnings.push(l), timeoutMs: 20, retryDelayMs: 0 });
	clearTimeout(open);
	assert.equal(ok, false);
	assert.equal(warnings.length, 1);
});

test("Report run end posts run.finished with the job's status, for a run that had a task", async () => {
	const r = relay();
	assert.equal(await reportRunEnd({ ...relayEnv, FEANOR_TASK_ISSUE: "12", JOB_STATUS: "cancelled" }, { fetchFn: r.fetchFn }), true);
	assert.deepEqual(r.posted(), [{ kind: "run.finished", issue: 12, data: { status: "cancelled" } }]);
	// No task, no row.
	assert.equal(await reportRunEnd({ ...relayEnv, JOB_STATUS: "success" }, { fetchFn: r.fetchFn }), false);
	assert.equal(r.calls.length, 1);
	// A status that isn't a plain word is reported as unknown.
	await reportRunEnd({ ...relayEnv, FEANOR_TASK_ISSUE: "12", JOB_STATUS: "x y" }, { fetchFn: r.fetchFn });
	assert.deepEqual(r.posted()[1]?.data, { status: "unknown" });
	// A relay that's down doesn't fail the step.
	assert.equal(await reportRunEnd({ ...relayEnv, FEANOR_TASK_ISSUE: "12", JOB_STATUS: "success" }, { fetchFn: relay(502).fetchFn, warn: () => {} }), false);
});

test("rememberTask hands the issue to the workflow's later steps", () => {
	const file = join(mkdtempSync(join(tmpdir(), "gh-env-")), "env");
	rememberTask(12, { GITHUB_ENV: file });
	assert.equal(readFileSync(file, "utf8"), "FEANOR_TASK_ISSUE=12\n");
	rememberTask(13, {}); // a local run has no GITHUB_ENV: nothing happens
});

test("run-stage.ts logs each of the runner's rows from main", () => {
	const src = readFileSync(new URL("./run-stage.ts", import.meta.url), "utf8");
	const main = src.slice(src.indexOf("export async function main("));
	for (const call of ["runStarted(", "rememberTask(", "budgetBlocked(", "stageStarted(", "stageFinished("]) assert.ok(main.includes(call), `main calls ${call}`);
	// run.started comes before the stage loop, stage.started before claude runs.
	assert.ok(main.indexOf("runStarted(") < main.indexOf("for (let first = true"));
	assert.ok(main.indexOf("stageStarted(") < main.indexOf("runClaude("));
});
