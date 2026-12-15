// `/runner/activity` for the runner's own rows (specs/observability.md, Writing). The route is
// authenticated by Actions OIDC in runner.ts, which passes the token's `run` access (its repository
// and run) here.
//
//   POST {kind, issue, stage?, failed?, duration_ms?, cost_usd?, data?}   one row: run.started,
//        run.finished, stage.started, stage.finished, gate.blocked or budget.blocked
//   GET  ?issue=<tracking issue>&limit=<n>   the task's recent rows, newest first (behavior 11)
//
// The relay writes each row's message from a template and fills the task's integration IDs from
// its own records, so the runner's body never reaches a message.
import { activityView } from "./activity-query.ts";
import { parseBody } from "./body.ts";
import { runStartedAt, stoppedSince, taskActivity, taskRef } from "./data/activity.ts";
import { agentSessionOf } from "./data/sessions.ts";
import { checkEntry, log } from "./log.ts";
import { RunnerActivityQuery, RunnerLog } from "./schemas/runner.ts";
import type { RunAccess } from "./types/access.ts";
import type { ActivityIds, Level, Outcome, UncheckedEntry } from "./types/activity.ts";
import type { Env } from "./types/env.ts";

const text = (s: string, status = 200) => new Response(s, { status });

/** The IDs the relay already holds for a task's integration: its Linear session, else GitHub. */
async function taskIds(env: Env, access: RunAccess, issue: number): Promise<ActivityIds> {
	const session = await agentSessionOf(access, env.DB, access.repo, issue);
	if (!session) return { integration: "github" };
	// The identifier and workspace are on the task's earlier rows (its webhook and dispatch).
	const known = await taskRef(access, env.DB, access.repo, issue);
	return {
		integration: "linear",
		external_session: session.agent_session_id ?? null,
		external_ref: known?.external_ref ?? null,
		account: known?.account ?? null,
	};
}

/** `run.finished`'s outcome and level from the job's status: a cancel after a stop is `stopped`. */
async function runEnd(env: Env, access: RunAccess, issue: number, status: string, now: number): Promise<{ outcome: Outcome; level: Level; said: string }> {
	if (status === "success") return { outcome: "ok", level: "info", said: "finished" };
	if (status === "cancelled") {
		// Since this run reported its start, else two hours and ten minutes ago (the longest a run lasts).
		const since = (access.runId ? await runStartedAt(access, env.DB, access.runId) : null) ?? now - 130 * 60_000;
		if (await stoppedSince(access, env.DB, access.repo, issue, since)) return { outcome: "stopped", level: "info", said: "was stopped" };
		// GitHub reports a timeout as a cancel too.
		return { outcome: "failed", level: "warn", said: "was cancelled or timed out" };
	}
	return { outcome: "failed", level: "error", said: "failed" };
}

const usd = (n: unknown): string => (typeof n === "number" ? `$${n.toFixed(2)}` : "?");

/** `POST /runner/activity` with a `kind`: writes the row. 400 when its fields or `data` don't check. */
export async function handleRunnerLog(env: Env, ctx: ExecutionContext | undefined, access: RunAccess, json: unknown, now: number = Date.now()): Promise<Response> {
	const p = parseBody(RunnerLog, json, "runner activity");
	const repo = access.repo;
	const task = `${repo} #${p.issue}`;
	const stage = p.stage ? `\`${p.stage}\`` : "a stage";
	const ids: ActivityIds = { ...(await taskIds(env, access, p.issue)), repo, issue: p.issue, run_id: access.runId, stage: p.stage ?? null };
	const base = { ...ids, source: "runner" as const, kind: p.kind, data: p.data, duration_ms: p.duration_ms ?? null, cost_usd: p.cost_usd ?? null };
	let entry: UncheckedEntry;
	switch (p.kind) {
		case "run.started":
			entry = { ...base, level: "info", outcome: "ok", message: `Run started for ${task}` };
			break;
		case "run.finished": {
			const status = typeof p.data?.status === "string" ? p.data.status : "unknown";
			const end = await runEnd(env, access, p.issue, status, now);
			entry = { ...base, stage: null, level: end.level, outcome: end.outcome, message: `Run for ${task} ${end.said}` };
			break;
		}
		case "stage.started":
			entry = { ...base, level: "info", outcome: "ok", message: `Started ${stage} on ${task}` };
			break;
		case "stage.finished":
			entry = p.failed
				? { ...base, level: "warn", outcome: "failed", message: `${stage} failed on ${task}` }
				: { ...base, level: "info", outcome: "ok", message: `Finished ${stage} on ${task}` };
			break;
		case "gate.blocked": {
			const gate = typeof p.data?.gate === "string" ? p.data.gate : "a";
			entry = { ...base, level: "info", outcome: "blocked", message: `${stage} on ${task} is held at the ${gate} gate` };
			break;
		}
		case "budget.blocked":
			entry = { ...base, level: "warn", outcome: "blocked", message: `${stage} on ${task} stopped at its budget (${usd(p.data?.spent_usd)} of ${usd(p.data?.budget_usd)})` };
			break;
	}
	const checked = checkEntry(entry);
	if (!checked.ok) return text(`bad activity: ${checked.error}`, 400);
	log(env, ctx, entry, now);
	return text("ok");
}

const MAX_ROWS = 200;

/** `GET /runner/activity?issue=`: the task's recent rows in this repository, newest first. */
export async function handleRunnerActivity(request: Request, env: Env, access: RunAccess): Promise<Response> {
	const q = parseBody(RunnerActivityQuery, Object.fromEntries(new URL(request.url).searchParams), "runner activity query");
	const rows = await taskActivity(access, env.DB, access.repo, q.issue, Math.min(q.limit ?? 50, MAX_ROWS));
	return Response.json({ data: rows.map(activityView) }, { headers: { "cache-control": "no-store" } });
}
