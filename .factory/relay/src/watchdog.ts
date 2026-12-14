// The watchdog (specs/observability.md, behavior 4): every 5 minutes the cron trigger runs this
// over the activity log and flags work that started and never finished, with a `watchdog.flagged`
// row. A new flag is told to the task's integration through the registry, once; a failed
// notification is its own `warn` row and isn't retried. The same pass prunes old rows (behavior 5).
//
// It knows nothing about Linear or GitHub: integrations come from src/integrations/index.ts, and the
// Actions run is read through `deps.runConclusion`, which the scheduled handler passes in.
import { all } from "./db.ts";
import { integrations } from "./integrations/index.ts";
import { errorData, log } from "./log.ts";
import { ActivityRow } from "./schemas/activity.ts";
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
export const DEFAULT_RETENTION_DAYS = 30;

/** A flag of `cause` raised for `alias`'s task since that row: the rule doesn't flag it again. */
const flaggedSince = (alias: string, cause: FlagCause, same: string) => `NOT EXISTS (
	SELECT 1 FROM activity f WHERE f.kind = 'watchdog.flagged' AND f.at >= ${alias}.at AND ${same}
	AND json_extract(f.data, '$.cause') = '${cause}')`;

/**
 * Run never started: a dispatch (but a stop, which runs no stage) with no `run.started` on its task
 * since. A task whose earlier run is still going is skipped: the new run waits behind it.
 */
export const RUN_NOT_STARTED = `SELECT d.* FROM activity d
	WHERE d.kind = 'dispatch.sent' AND d.at <= ?1 AND d.at > ?2 AND d.repo IS NOT NULL AND d.issue IS NOT NULL
	AND coalesce(json_extract(d.data, '$.event_type'), '') <> 'console-stop'
	AND NOT EXISTS (SELECT 1 FROM activity r WHERE r.kind = 'run.started' AND r.repo = d.repo AND r.issue = d.issue AND r.at >= d.at)
	AND NOT EXISTS (SELECT 1 FROM activity r WHERE r.kind = 'run.started' AND r.repo = d.repo AND r.issue = d.issue AND r.at > ?3
		AND NOT EXISTS (SELECT 1 FROM activity e WHERE e.kind = 'run.finished' AND e.run_id = r.run_id))
	AND ${flaggedSince("d", "run_not_started", "f.repo = d.repo AND f.issue = d.issue")}
	ORDER BY d.at`;

/** Run never ended: a `run.started` with no `run.finished` for its run. */
export const RUN_NOT_ENDED = `SELECT r.* FROM activity r
	WHERE r.kind = 'run.started' AND r.at <= ?1 AND r.at > ?2 AND r.run_id IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM activity e WHERE e.kind = 'run.finished' AND e.run_id = r.run_id)
	AND ${flaggedSince("r", "run_not_ended", "f.run_id = r.run_id")}
	ORDER BY r.at`;

/**
 * Request left unanswered: an integration's request in a conversation (a Linear agent session) with
 * no other row on that conversation since: no dispatch, no reply, no refusal, no error.
 */
export const REQUEST_UNANSWERED = `SELECT w.* FROM activity w
	WHERE w.kind = 'webhook.received' AND w.level <> 'debug' AND w.at <= ?1 AND w.at > ?2 AND w.external_session IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.at >= w.at AND a.external_session = w.external_session
		AND a.id <> w.id AND a.kind <> 'webhook.received')
	AND ${flaggedSince("w", "request_unanswered", "f.external_session = w.external_session")}
	ORDER BY w.at`;

/**
 * The flags still open: a flag is open until a later row on the same task (its repository and
 * issue, else its conversation) has outcome `ok`, such as the run starting or a reply.
 */
export const OPEN_FLAGS = `SELECT f.* FROM activity f WHERE f.kind = 'watchdog.flagged'
	AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.at > f.at AND a.outcome = 'ok' AND (
		(f.issue IS NOT NULL AND a.repo = f.repo AND a.issue = f.issue)
		OR (f.issue IS NULL AND f.external_session IS NOT NULL AND a.external_session = f.external_session)))
	ORDER BY f.at DESC`;

/** The open flags (OPEN_FLAGS), newest first. */
export const openFlags = (db: D1Database): Promise<ActivityRow[]> => all(ActivityRow, db.prepare(OPEN_FLAGS), "watchdog open flags");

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
export function retentionDays(env: Pick<Env, "ACTIVITY_RETENTION_DAYS">): number {
	const raw = env.ACTIVITY_RETENTION_DAYS?.trim();
	if (!raw) return DEFAULT_RETENTION_DAYS;
	const n = Number(raw);
	return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_RETENTION_DAYS;
}

/** Deletes rows older than the retention; returns how many. Retention 0 keeps every row. */
export async function prune(env: Env, now: number): Promise<number> {
	const days = retentionDays(env);
	if (days === 0) return 0;
	const r = await env.DB.prepare("DELETE FROM activity WHERE at < ?").bind(now - days * 86_400_000).run();
	return Number(r.meta.changes ?? 0);
}

/** One pass: the three rules, a notification per new flag, then pruning. Never throws. */
export async function runWatchdog(env: Env, ctx: ExecutionContext | undefined, deps: WatchdogDeps): Promise<WatchdogResult> {
	const { now } = deps;
	const registry = deps.registry ?? integrations(env);
	const result: WatchdogResult = { flagged: 0, notified: 0, pruned: 0 };
	const failed = (what: string, e: unknown, ids: ActivityIds = {}) =>
		log(env, ctx, { ...ids, level: "warn", source: "watchdog", kind: "error", outcome: "failed", message: `The watchdog couldn't ${what}`, data: errorData(`watchdog ${what}`.slice(0, 80), e) }, now);

	const rules: [FlagCause, string, unknown[]][] = [
		["run_not_started", RUN_NOT_STARTED, [now - START_WITHIN_MS, now - LOOKBACK_MS.run_not_started, now - END_WITHIN_MS]],
		["run_not_ended", RUN_NOT_ENDED, [now - END_WITHIN_MS, now - LOOKBACK_MS.run_not_ended]],
		["request_unanswered", REQUEST_UNANSWERED, [now - ANSWER_WITHIN_MS, now - LOOKBACK_MS.request_unanswered]],
	];
	for (const [cause, sql, params] of rules) {
		let rows: ActivityRow[];
		try {
			rows = await all(ActivityRow, env.DB.prepare(sql).bind(...params), `watchdog ${cause}`);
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
					conclusion = (await deps.runConclusion(env, row.repo, row.run_id)).slice(0, 80);
				} catch (e) {
					failed("read the run's conclusion", e, task);
				}
			const { flag, message } = describeFlag(cause, row, conclusion);
			log(env, ctx, { ...task, level: "error", source: "watchdog", kind: "watchdog.flagged", outcome: "failed", message, data: { cause, ...(conclusion ? { conclusion } : {}) } }, now);
			result.flagged++;
			const integration = row.integration ? registry.get(row.integration) : undefined;
			if (!integration) continue;
			try {
				await integration.notify(env, task, flag);
				result.notified++;
			} catch (e) {
				failed(`notify ${integration.name}`, e, task);
			}
		}
	}
	try {
		result.pruned = await prune(env, now);
	} catch (e) {
		failed("prune old rows", e);
	}
	return result;
}
