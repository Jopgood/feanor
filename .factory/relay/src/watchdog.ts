// The watchdog (specs/observability.md, behavior 4): every 5 minutes the cron trigger runs this
// over the activity log and flags work that started and never finished, with a `watchdog.flagged`
// row. A new flag is told to the task's integration through the registry, once; a failed
// notification is its own `warn` row and isn't retried. The same pass prunes old rows (behavior 5) and
// old run traces (traces.ts) and images (uploads.ts), each on its own, so one failing doesn't hold up the other.
//
// It knows nothing about Linear or GitHub: integrations come from src/integrations/index.ts, and the
// Actions run is read through `deps.runConclusion`, which the scheduled handler passes in.
import { pruneActivity, watchdogRows } from "./data/activity.ts";
import { integrations } from "./integrations/index.ts";
import { errorData, log } from "./log.ts";
import { announce } from "./outputs.ts";
import { days, expiry } from "./retention.ts";
import type { ActivityRow } from "./schemas/activity.ts";
import { pruneTraces } from "./traces.ts";
import { pruneUploads } from "./uploads.ts";
import type { Access } from "./types/access.ts";
import type { ActivityIds } from "./types/activity.ts";
import type { Env } from "./types/env.ts";
import type { Flag, FlagCause, IntegrationTask } from "./types/integration.ts";
import type { WatchdogDeps, WatchdogResult } from "./types/watchdog.ts";

const MINUTE = 60_000;
/** A dispatch with no `run.started` this long after it. */
export const START_WITHIN_MS = 10 * MINUTE;
/** The stage timeout (factory.yml's `timeout-minutes: 120`) plus 10 minutes. */
export const END_WITHIN_MS = 130 * MINUTE;
/** An integration's request with nothing after it this long. */
export const ANSWER_WITHIN_MS = 2 * MINUTE;
/** How far back each rule looks: past the cron's own interval, so a late or missed pass still sees it. */
const LOOKBACK_MS = { run_not_started: 6 * 60 * MINUTE, run_not_ended: 24 * 60 * MINUTE, request_unanswered: 60 * MINUTE };

export { openFlags } from "./data/activity.ts";

const where = (row: ActivityRow): string => (row.repo ? `${row.repo}${row.issue ? ` #${row.issue}` : ""}` : (row.external_ref ?? "a task"));

const RETRY = "You can retry it from the Feanor console.";

/** The flag's words for the person who asked, and the row's message. */
function describeFlag(cause: FlagCause, row: ActivityRow, conclusion?: string): { flag: Flag; message: string } {
	if (cause === "run_not_started")
		return {
			message: `Run never started for ${where(row)}: no run.started within 10 minutes of the dispatch`,
			flag: { cause, message: `Feanor sent this task's run to GitHub Actions, but it didn't start within 10 minutes. Actions may be turned off for the repository, or its factory workflow or a secret may be missing. ${RETRY}` },
		};
	if (cause === "run_not_ended")
		return {
			message: `Run ${row.run_id ?? ""} for ${where(row)} never reported its end${conclusion ? ` (GitHub: ${conclusion})` : ""}`,
			flag: {
				cause,
				message: `This task's run started more than two hours ago and never reported how it ended${conclusion ? ` (GitHub Actions says: ${conclusion})` : ""}. ${RETRY}`,
				...(conclusion ? { conclusion } : {}),
			},
		};
	return {
		message: `Request left unanswered for ${where(row)}: nothing within 2 minutes`,
		flag: { cause, message: `Feanor received this request but didn't start work on it or answer within 2 minutes. ${RETRY}` },
	};
}

const taskOf = (row: ActivityRow): IntegrationTask & ActivityIds => ({
	integration: row.integration,
	account: row.account,
	external_ref: row.external_ref,
	external_session: row.external_session,
	repo: row.repo,
	issue: row.issue,
	run_id: row.run_id,
});

/** `ACTIVITY_RETENTION_DAYS` as a number of days: default 30, 0 for no pruning. */
export const retentionDays = (env: Pick<Env, "ACTIVITY_RETENTION_DAYS">): number => days(env.ACTIVITY_RETENTION_DAYS);

/** Deletes rows older than the retention; returns how many. Retention 0 keeps every row. */
export async function prune(env: Env, access: Access, now: number): Promise<number> {
	const before = expiry(retentionDays(env), now);
	return before === null ? 0 : pruneActivity(access, env.DB, before);
}

/** One pass: the three rules, a notification per new flag, then pruning. Never throws. `access` is the cron's. */
export async function runWatchdog(env: Env, access: Access, ctx: ExecutionContext | undefined, deps: WatchdogDeps): Promise<WatchdogResult> {
	const { now } = deps;
	const registry = deps.registry ?? integrations(env);
	const result: WatchdogResult = { flagged: 0, notified: 0, pruned: 0, traces: 0, uploads: 0 };
	const failed = (what: string, e: unknown, ids: ActivityIds = {}) =>
		log(env, ctx, { ...ids, level: "warn", source: "watchdog", kind: "error", outcome: "failed", message: `The watchdog couldn't ${what}`, data: errorData(`watchdog ${what}`.slice(0, 80), e) }, now);

	const rules: [FlagCause, number[]][] = [
		["run_not_started", [now - START_WITHIN_MS, now - LOOKBACK_MS.run_not_started, now - END_WITHIN_MS]],
		["run_not_ended", [now - END_WITHIN_MS, now - LOOKBACK_MS.run_not_ended]],
		["request_unanswered", [now - ANSWER_WITHIN_MS, now - LOOKBACK_MS.request_unanswered]],
	];
	for (const [cause, params] of rules) {
		let rows: ActivityRow[];
		try {
			rows = await watchdogRows(access, env.DB, cause, params);
		} catch (e) {
			failed(`check ${cause}`, e);
			continue;
		}
		// Once per task and cause in a pass, even when several rows match.
		const seen = new Set<string>();
		for (const row of rows) {
			const key = cause === "request_unanswered" ? `s:${row.external_session}` : cause === "run_not_ended" ? `r:${row.run_id}` : `t:${row.repo}#${row.issue}`;
			if (seen.has(key)) continue;
			seen.add(key);
			const task = taskOf(row);
			let conclusion: string | undefined;
			if (cause === "run_not_ended" && row.repo && row.run_id)
				try {
					conclusion = (await deps.runConclusion(env, access, row.repo, row.run_id)).slice(0, 80);
				} catch (e) {
					failed("read the run's conclusion", e, task);
				}
			const { flag, message } = describeFlag(cause, row, conclusion);
			log(env, ctx, { ...task, level: "error", source: "watchdog", kind: "watchdog.flagged", outcome: "failed", message, data: { cause, ...(conclusion ? { conclusion } : {}) } }, now);
			result.flagged++;
			if (row.repo && row.issue) await announce({ env, access, scope: { ctx, source: "watchdog", ids: task } }, row.repo, row.issue, "watchdog", null, registry);
			const integration = row.integration ? registry.get(row.integration) : undefined;
			if (!integration) continue;
			try {
				await integration.notify(env, access, task, flag);
				result.notified++;
			} catch (e) {
				failed(`notify ${integration.name}`, e, task);
			}
		}
	}
	try {
		result.pruned = await prune(env, access, now);
	} catch (e) {
		failed("prune old rows", e);
	}
	try {
		result.traces = await pruneTraces(env, access, now);
	} catch (e) {
		failed("delete old traces", e);
	}
	try {
		result.uploads = await pruneUploads(env, access, now);
	} catch (e) {
		failed("delete old images", e);
	}
	return result;
}
