// The runner's rows in the relay's activity log (specs/observability.md, Writing): `run.started`,
// `stage.started`, `stage.finished`, `gate.blocked` and `budget.blocked` from run-stage.ts, and
// `run.finished` from the workflow's last step, `Report run end`, which runs this file:
//
//   FEANOR_TASK_ISSUE=<n> JOB_STATUS=<job.status> node .factory/runner/run-log.ts run-finished
//
// A failed post is a warning and never fails the run.
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { causeText, relayUrl, report } from "./report.ts";
import type { BudgetCheck } from "./types/gates.ts";
import type { Env } from "./types/io.ts";
import type { RunLogEntry, RunLogOptions } from "./types/run-log.ts";
import type { ClaudeRun } from "./types/task.ts";

/** One post's limit: the relay is a side channel, so a slow one doesn't hold up the run. */
export const LOG_TIMEOUT_MS = 10_000;

/** A name kept for a row's `data` only when it is a plain word (an event, a model, a route). */
const word = (s: string | null | undefined): string | undefined => (s && /^[\w.:/-]{1,80}$/.test(s) ? s : undefined);

/** Drops the unset fields of a row's `data`. */
const fields = (data: Record<string, string | number | undefined>): Record<string, string | number> =>
	Object.fromEntries(Object.entries(data).filter((e): e is [string, string | number] => e[1] !== undefined));

/** `run.started`, as soon as the runner has its task; `event` is the dispatch's type or the GitHub event. */
export const runStarted = (issue: number, event?: string): RunLogEntry => ({ kind: "run.started", issue, data: fields({ event: word(event) }) });

/** `stage.started`, just before `claude` runs the stage. */
export const stageStarted = (issue: number, stage: string, model?: string): RunLogEntry => ({ kind: "stage.started", issue, stage, data: fields({ model: word(model) }) });

/**
 * The rows for a finished stage: `stage.finished` with its cost and time, and `gate.blocked` when
 * a gate (approval, a rule, a merge) holds it.
 */
export function stageFinished(issue: number, stage: string, run: Pick<ClaudeRun, "failed" | "duration_ms" | "cost">, next: string, model?: string, gate?: string | null): RunLogEntry[] {
	const rows: RunLogEntry[] = [
		{ kind: "stage.finished", issue, stage, failed: run.failed, duration_ms: Math.max(0, Math.round(run.duration_ms)), cost_usd: Math.max(0, run.cost), data: fields({ result: word(next), model: word(model) }) },
	];
	if (gate) rows.push({ kind: "gate.blocked", issue, stage, data: { gate: gate.slice(0, 80) } });
	return rows;
}

/** `budget.blocked`, when the task's budget stops a stage before it runs. */
export const budgetBlocked = (issue: number, stage: string, check: Pick<BudgetCheck, "spent" | "budget">): RunLogEntry => ({
	kind: "budget.blocked",
	issue,
	stage,
	data: { budget_usd: check.budget ?? 0, spent_usd: check.spent },
});

/** Posts one row to `/runner/activity`. True when the relay took it; never throws. */
export async function logRun(entry: RunLogEntry, { env = process.env, fetchFn = fetch, warn = console.log, timeoutMs = LOG_TIMEOUT_MS, retryDelayMs }: RunLogOptions = {}): Promise<boolean> {
	if (!relayUrl(env)) return false;
	const timed = (url: string, init?: RequestInit) => fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
	try {
		await report("activity", entry, { env, fetchFn: timed, ...(retryDelayMs === undefined ? {} : { retryDelayMs }) });
		return true;
	} catch (e) {
		warn(`::warning::Logging ${entry.kind} to the relay failed: ${causeText(e)}`);
		return false;
	}
}

/**
 * Writes the task's issue to `GITHUB_ENV`, so the workflow's `Report run end` step knows which task
 * this run was for. Without `GITHUB_ENV` (a local run) it does nothing.
 */
export function rememberTask(issue: number, env: Env = process.env): void {
	const file = env.GITHUB_ENV;
	if (file) appendFileSync(file, `FEANOR_TASK_ISSUE=${issue}\n`);
}

/** `Report run end`: posts `run.finished` with the job's status. Skipped when the run had no task. */
export async function reportRunEnd(env: Env = process.env, options: RunLogOptions = {}): Promise<boolean> {
	const issue = Number(env.FEANOR_TASK_ISSUE);
	if (!Number.isInteger(issue) || issue <= 0) return false;
	const status = /^[a-z_]{1,40}$/.test(env.JOB_STATUS ?? "") ? (env.JOB_STATUS ?? "") : "unknown";
	return logRun({ kind: "run.finished", issue, data: { status } }, { env, ...options });
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "run-finished") {
	// Never fails the step: the run's own result is what the job reports.
	await reportRunEnd().catch((e: unknown) => console.log(`::warning::Report run end failed: ${causeText(e)}`));
}
