// Seeded activity for the fixtures server: a few hundred rows over the last week across both
// fixture repositories, as the relay and the runner would write them. Every kind appears, with
// some failures, an open watchdog flag, and two that were cleared. `/api/activity` then runs the relay's own SQL
// (data/activity.ts) on node:sqlite over these rows, so the view and its filters are realistic.
// Each entry passes the relay's `checkEntry`, so a seed can't drift from the kinds' schemas.
import type { DatabaseSync } from "node:sqlite";
import { INSERT_ACTIVITY } from "../../.factory/relay/src/data/activity.ts";
import { ACTIVITY_COLUMNS, activityRow, checkEntry } from "../../.factory/relay/src/log.ts";
import type { ActivityEntry } from "../../.factory/relay/src/types/activity.ts";
import type { SeedTask } from "./types/fixtures.ts";

const MIN = 60_000;

/** A small seeded PRNG (mulberry32), so every start seeds the same story. */
function random(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const STAGES = ["triage", "spec", "implement", "handoff"];

/** One task's rows, from its webhook to its run's end, starting `start` ms ago. */
function story(task: SeedTask, start: number, now: number, rand: () => number): [number, ActivityEntry][] {
	const out: [number, ActivityEntry][] = [];
	let t = now - start;
	const at = (gapMs: number) => (t += gapMs);
	const linear = task.ref !== null;
	const ids = {
		repo: task.repo,
		issue: task.issue,
		integration: linear ? "linear" : "github",
		account: linear ? task.org : null,
		external_ref: task.ref,
		external_session: linear ? `sess-${task.issue}` : null,
	};
	const source = linear ? "linear" : "github";
	const delivery = `dlv-${task.repo}-${task.issue}-${Math.floor(rand() * 1e6)}`;
	const runId = String(9_000_000 + Math.floor(rand() * 999_999));
	out.push([at(0), { ...ids, level: "info", source, kind: "webhook.received", outcome: "ok", delivery_id: delivery, message: `Received a ${linear ? "Linear AgentSessionEvent (created)" : "GitHub issues (opened)"}`, data: { event: linear ? "AgentSessionEvent" : "issues", action: linear ? "created" : "opened" } }]);
	const event = linear ? "factory-event" : "github-issues";
	out.push([at(800 + rand() * 1500), { ...ids, level: "info", source, kind: "dispatch.sent", outcome: "ok", delivery_id: delivery, message: `Dispatched ${linear ? `${event} (requested)` : event} to ${task.repo} #${task.issue}`, data: { event_type: event, ...(linear && { event: "requested" }), status: 204 } }]);
	// A running task's run started late, so the watchdog flagged it; the start cleared the flag.
	if (task.running)
		out.push([at(10 * MIN), { ...ids, level: "error", source: "watchdog", kind: "watchdog.flagged", outcome: "failed", message: `No run started for ${task.repo} #${task.issue} within 10 minutes of its dispatch`, data: { cause: "run_not_started" } }]);
	out.push([at(15_000 + rand() * 30_000), { ...ids, run_id: runId, level: "info", source: "runner", kind: "run.started", outcome: "ok", message: `Run ${runId} started for ${task.repo} #${task.issue}`, data: { event } }]);
	if (task.running) {
		// Still going: its first stage is done and the next has started.
		out.push([at(3_000), { ...ids, run_id: runId, stage: "triage", level: "info", source: "runner", kind: "stage.started", outcome: "ok", message: "Stage triage started", data: { model: "sonnet" } }]);
		out.push([at(48_000), { ...ids, run_id: runId, stage: "triage", level: "info", source: "runner", kind: "stage.finished", outcome: "ok", duration_ms: 48_000, cost_usd: 0.31, message: "Stage triage finished", data: { result: "ok", model: "sonnet" } }]);
		out.push([at(3_000), { ...ids, run_id: runId, stage: "implement", level: "info", source: "runner", kind: "stage.started", outcome: "ok", message: "Stage implement started", data: { model: "opus" } }]);
		return out;
	}
	const stages = STAGES.slice(0, 1 + Math.floor(rand() * STAGES.length));
	let failed = false;
	let stopped = false;
	for (const stage of stages) {
		const model = stage === "triage" || stage === "handoff" ? "sonnet" : "opus";
		out.push([at(2_000 + rand() * 5_000), { ...ids, run_id: runId, stage, level: "info", source: "runner", kind: "stage.started", outcome: "ok", message: `Stage ${stage} started`, data: { model } }]);
		const roll = rand();
		if (stage === "implement" && roll < 0.12) {
			out.push([at(1_000), { ...ids, run_id: runId, stage, level: "warn", source: "runner", kind: "gate.blocked", outcome: "blocked", message: `Gate merge-risk held ${stage}`, data: { gate: "merge-risk", reason: "risk is high" } }]);
			break;
		}
		if (roll > 0.97) {
			out.push([at(1_000), { ...ids, run_id: runId, stage, level: "warn", source: "runner", kind: "budget.blocked", outcome: "blocked", message: `Budget reached before ${stage}`, data: { budget_usd: 5, spent_usd: 5.12 } }]);
			break;
		}
		const ms = Math.round((stage === "implement" ? 240_000 : 40_000) * (0.5 + rand() * 2));
		const cost = Math.round((stage === "implement" ? 3 : 0.4) * (0.4 + rand()) * 100) / 100;
		failed = stage === "implement" && roll > 0.85;
		stopped = !failed && roll < 0.04;
		const result = failed ? "failed" : stopped ? "stopped" : "ok";
		out.push([at(ms), {
			...ids, run_id: runId, stage, level: failed ? "error" : "info", source: "runner", kind: "stage.finished",
			outcome: failed ? "failed" : stopped ? "stopped" : "ok", duration_ms: ms, cost_usd: cost,
			message: `Stage ${stage} ${failed ? "failed" : stopped ? "was stopped" : "finished"}`, data: { result, model },
		}]);
		if (failed || stopped) break;
	}
	if (stopped)
		out.push([at(500), { ...ids, level: "info", source: "console", kind: "console.action", outcome: "ok", message: `Console stop on ${task.repo} #${task.issue}`, data: { action: "stop" } }]);
	const status = failed ? "failure" : stopped ? "cancelled" : "success";
	out.push([at(3_000), { ...ids, run_id: runId, level: failed ? "error" : "info", source: "runner", kind: "run.finished", outcome: failed ? "failed" : stopped ? "stopped" : "ok", message: `Run ${runId} ended: ${status}`, data: { status } }]);
	if (failed && rand() < 0.5)
		out.push([at(60_000), { ...ids, level: "info", source: "console", kind: "console.action", outcome: "ok", message: `Console retry on ${task.repo} #${task.issue}`, data: { action: "retry" } }]);
	return out.filter(([when]) => when <= now);
}

/** Seeds the activity table: about 300 rows, newest within the last minutes. */
export function seedActivity(db: DatabaseSync, tasks: SeedTask[], org: string, now: number = Date.now()): number {
	const rand = random(42);
	const rows: [number, ActivityEntry][] = [];
	// The fixture tasks, recently; then older background tasks over the week.
	tasks.forEach((task, i) => rows.push(...story(task, (5 + i * 11) * MIN, now, rand)));
	for (let n = 0; n < 34; n++) {
		const base = tasks[n % tasks.length];
		if (!base) continue;
		const ago = Math.round((60 + rand() * 7 * 24 * 60) * MIN);
		rows.push(...story({ ...base, running: false, issue: 20 + n, ref: base.ref ? `JOP-${200 + n}` : null }, ago, now, rand));
	}
	// Webhooks before any repository: an unlinked team, a duplicate, and a bad signature.
	for (let n = 0; n < 6; n++) {
		const when = now - Math.round(rand() * 3 * 24 * 60 * MIN);
		rows.push([when, { level: "warn", source: "linear", kind: "webhook.ignored", outcome: "skipped", integration: "linear", account: org, delivery_id: `dlv-unlinked-${n}`, message: "Ignored a Linear webhook: team not linked", data: { event: "AgentSessionEvent", action: "created", reason: "team not linked" } }]);
	}
	rows.push([now - 42 * MIN, { level: "debug", source: "linear", kind: "webhook.ignored", outcome: "skipped", integration: "linear", account: org, delivery_id: "dlv-dup", message: "Ignored a Linear webhook: duplicate", data: { event: "AgentSessionEvent", action: "prompted", reason: "duplicate" } }]);
	rows.push([now - 90 * MIN, { level: "warn", source: "github", kind: "webhook.rejected", outcome: "failed", message: "Rejected a github webhook: bad signature", data: { reason: "bad signature", status: 401 } }]);
	// Failures the relay logs, and a dispatch GitHub refused.
	const marky = tasks.find((t) => t.repo.endsWith("/marky")) ?? tasks[0];
	if (marky) {
		rows.push([now - 27 * MIN, { repo: marky.repo, issue: marky.issue, level: "error", source: "linear", kind: "dispatch.failed", outcome: "failed", integration: "linear", account: org, external_ref: marky.ref, message: `GitHub refused the factory-event (requested) dispatch to ${marky.repo} #${marky.issue}`, data: { event_type: "factory-event", event: "requested", status: 422, error: "Unexpected inputs provided" } }]);
		rows.push([now - 26 * MIN, { repo: marky.repo, issue: marky.issue, level: "error", source: "linear", kind: "error", outcome: "failed", integration: "linear", account: org, external_ref: marky.ref, message: "Couldn't start a run for a Linear session", data: { where: "agent session", error: "dispatch 422" } }]);
		// An open flag: a dispatch with no run.started (step 2's watchdog writes these).
		rows.push([now - 15 * MIN, { repo: marky.repo, issue: marky.issue, level: "error", source: "watchdog", kind: "watchdog.flagged", outcome: "failed", integration: "linear", account: org, external_ref: marky.ref, message: `No run started for ${marky.repo} #${marky.issue} within 10 minutes of its dispatch`, data: { cause: "run_not_started" } }]);
	}
	rows.push([now - 3 * 60 * MIN, { level: "warn", source: "console", kind: "error", outcome: "failed", repo: tasks[0]?.repo ?? null, message: `Couldn't read the blueprint for ${tasks[0]?.repo ?? "a repository"}`, data: { where: "the blueprint", error: "GitHub 502: Server Error" } }]);
	rows.push([now - 8 * MIN, { level: "debug", source: "relay", kind: "webhook.received", outcome: "ok", integration: "linear", account: org, message: "Finished a Linear delivery with 202", data: {} }]);

	const insert = db.prepare(INSERT_ACTIVITY);
	let n = 0;
	for (const [at, entry] of rows.sort((a, b) => a[0] - b[0])) {
		const checked = checkEntry(entry);
		if (!checked.ok) throw new Error(`fixture activity: ${checked.error}`);
		const row = activityRow(entry, checked.data, Math.round(at));
		insert.run(...ACTIVITY_COLUMNS.map((c) => row[c]));
		n++;
	}
	return n;
}
