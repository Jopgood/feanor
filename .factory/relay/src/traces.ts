// Run traces (specs/run-traces.md): what happened inside each stage run. Spans are in D1
// (data/traces.ts), and the full redacted transcript in R2, through the optional TRACES binding.
//
//   POST /runner/spans                  a trace and its spans (runner/schemas/trace.ts); answers whether to send the transcript
//   PUT /runner/transcript?trace=<id>   the gzipped transcript, streamed to R2
//   GET /api/repos/:owner/:repo/traces/:id              the trace, its spans and the run's other traces
//   GET /api/repos/:owner/:repo/traces/:id/transcript   the transcript, still gzipped
//
// runner.ts and api.ts authenticate the caller and pass its access. Every route finds the D1 row with
// that access first, so R2 is never read or written for a trace the caller can't see. The R2 key is
// worked out from the row. A row is written before its object and deleted after it, so there is never
// an object that no row leads to.
import type { StepRecord } from "../../runner/schemas/step.ts";
import { TraceSpans } from "../../runner/schemas/trace.ts";
import type { SpansResponse } from "../../runner/schemas/relay.ts";
import { parseBody } from "./body.ts";
import { isInstalled } from "./data/installations.ts";
import { deleteTraces, expiredTraces, findTrace, runTraces, saveTrace, setTranscript, spansOf, taskTraces } from "./data/traces.ts";
import { StatusError } from "./errors.ts";
import { errorData, logIn, withIds } from "./log.ts";
import { days, expiry } from "./retention.ts";
import type { TraceRow, TraceSummaryRow } from "./schemas/d1.ts";
import { exportTrace } from "./trace-export.ts";
import type { Access, RunAccess } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { TaskDetail } from "./types/api.ts";
import type { Env } from "./types/env.ts";
import type { StepTrace, TraceSummary, TraceView } from "./types/traces.ts";

/** The largest transcript taken, compressed; the runner cuts one down to this. */
export const MAX_TRANSCRIPT_BYTES = 50 * 1024 * 1024;
/** How many expired traces one pass deletes. R2 takes up to 1,000 keys in one call. */
export const PRUNE_LIMIT = 500;

const text = (s: string, status = 200) => new Response(s, { status });

const keyOf = (t: Pick<TraceRow, "id" | "repo">): string => `traces/${t.repo}/${t.id}.jsonl.gz`;
const runUrl = (repo: string, runId: string): string => `https://github.com/${repo}/actions/runs/${encodeURIComponent(runId)}`;
const summary = (repo: string, t: TraceSummaryRow): TraceSummary => ({ ...t, run_url: runUrl(repo, t.run_id) });

/** `TRACE_RETENTION_DAYS` as a number of days: default 30, 0 for no pruning. */
export const traceRetentionDays = (env: Pick<Env, "TRACE_RETENTION_DAYS">): number => days(env.TRACE_RETENTION_DAYS);

// ---------- /runner ----------

export async function handleSpans(env: Env, scope: LogScope, access: RunAccess, body: string, now: number = Date.now()): Promise<Response> {
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return text("bad request", 400);
	}
	const t = parseBody(TraceSpans, json, "runner spans");
	if (t.trace.issue < 1 || !access.runId) return text("a trace needs its issue and its run", 400);
	if (!(await isInstalled(access, env.DB, access.repo))) return text("the GitHub App is not installed on this repository", 403);
	const saved = await saveTrace(access, env.DB, access.repo, access.runId, t, now);
	// Only the upload that stored it, so a repeated one isn't exported twice.
	if (saved) exportTrace(env, scope, access, access.runId, t);
	// Refused, but the runner may be here again because its transcript didn't arrive.
	const stored = !saved && (await findTrace(access, env.DB, access.repo, t.trace.id))?.transcript_bytes != null;
	const answer: SpansResponse = { transcript: stored ? "stored" : env.TRACES ? "wanted" : "no-bucket" };
	return Response.json(answer, { status: saved ? 200 : 409 });
}

export async function handleTranscript(request: Request, env: Env, scope: LogScope, access: RunAccess): Promise<Response> {
	const trace = await findTrace(access, env.DB, access.repo, new URL(request.url).searchParams.get("trace") ?? "");
	if (!trace) return text("not found", 404);
	if (trace.transcript_bytes !== null) return text("this trace's transcript is already stored", 409);
	if (!env.TRACES) return text("this relay has no bucket for transcripts", 501);
	// R2 takes a stream only when its length is known.
	const length = Number(request.headers.get("content-length") ?? "");
	if (!request.body || !length) return text("a transcript needs a body with its length", 411);
	if (length > MAX_TRANSCRIPT_BYTES) return text("transcript too large", 413);
	const key = keyOf(trace);
	try {
		const put = await env.TRACES.put(key, request.body, {
			// Never over an object that is there.
			onlyIf: new Headers({ "If-None-Match": "*" }),
			httpMetadata: { contentType: "application/x-ndjson", contentEncoding: "gzip" },
		});
		// Not put: an earlier upload got here, but its row wasn't updated.
		const size = put?.size ?? (await env.TRACES.head(key))?.size;
		if (size === undefined) throw new Error("R2 kept no object");
		if (!(await setTranscript(access, env.DB, access.repo, trace.id, size)) && !(await findTrace(access, env.DB, access.repo, trace.id))) {
			// The trace was deleted in the meantime.
			await env.TRACES.delete(key);
			return text("not found", 404);
		}
		return put ? text("ok") : text("this trace's transcript is already stored", 409);
	} catch (e) {
		logIn(env, withIds(scope, { issue: trace.issue, run_id: trace.run_id, stage: trace.stage }), {
			kind: "error", level: "error", outcome: "failed", message: "Couldn't store a trace's transcript", data: errorData("runner transcript", e),
		});
		return text("couldn't store the transcript", 502);
	}
}

// ---------- /api ----------

const notFound = () => new StatusError(404, "Not found.");

/** The response for `traces/:id[/transcript]` in `repo`, or null for any other path. */
export async function tracesApi(env: Env, access: Access, repo: string, parts: string[]): Promise<Response | null> {
	const [route, id, sub] = parts;
	if (route !== "traces" || !id || parts.length > 3 || (parts.length === 3 && sub !== "transcript")) return null;
	const row = await findTrace(access, env.DB, repo, id);
	if (!row) throw notFound();
	if (sub) return transcript(env, row);
	const [spans, run] = await Promise.all([spansOf(access, env.DB, repo, id), runTraces(access, env.DB, row)]);
	const { created_at: _, ...trace } = row;
	const view: TraceView = { trace: { ...trace, run_url: runUrl(row.repo, row.run_id) }, spans, run: run.map((t) => summary(row.repo, t)) };
	return Response.json(view, { headers: { "Cache-Control": "no-store" } });
}

/** The transcript as it is stored. The browser unpacks it, since that can take more CPU than a Worker gets. */
async function transcript(env: Env, row: TraceRow): Promise<Response> {
	const object = row.transcript_bytes === null ? null : await env.TRACES?.get(keyOf(row));
	if (!object) throw new StatusError(404, "This trace's full content isn't stored.");
	return new Response(object.body, {
		encodeBody: "manual",
		headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Content-Encoding": "gzip", "Cache-Control": "private", "X-Content-Type-Options": "nosniff" },
	});
}

/** Tells what became of a trace made at `at` (epoch ms), given the IDs still `stored`. */
export function stepTrace(env: Pick<Env, "TRACE_RETENTION_DAYS">, stored: ReadonlySet<string>, now: number): (id: string | null, at: number) => StepTrace {
	const before = expiry(traceRetentionDays(env), now);
	return (id, at) => ({ id, status: id && stored.has(id) ? "stored" : id && before !== null && at < before ? "expired" : "missing" });
}

/** A task's steps with the state of each one's trace, and its traces that were cut off, which have no step. */
export async function withTraces(
	env: Env,
	access: Access,
	repo: string,
	issue: number,
	steps: StepRecord[],
	now: number = Date.now(),
): Promise<Pick<TaskDetail, "steps" | "interruptedTraces">> {
	const traces = await taskTraces(access, env.DB, repo, issue);
	const stored = new Set(traces.map((t) => t.id));
	const trace = stepTrace(env, stored, now);
	return {
		steps: steps.map((s) => {
			const { trace_id, ...step } = s;
			return { ...step, trace: trace(trace_id ?? null, Date.parse(s.started_at) + s.duration_ms) };
		}),
		interruptedTraces: traces.filter((t) => t.status === "interrupted").map((t) => summary(repo, t)),
	};
}

// ---------- the cron (watchdog.ts) ----------

/**
 * Deletes up to `PRUNE_LIMIT` traces older than the retention, from R2 first, then D1; returns how
 * many. When either fails, their rows are still there, so the next pass finishes them. If the bucket's
 * binding was removed, a trace with a transcript stays, since nothing else leads to its object.
 */
export async function pruneTraces(env: Env, access: Access, now: number): Promise<number> {
	const before = expiry(traceRetentionDays(env), now);
	if (before === null) return 0;
	const old = await expiredTraces(access, env.DB, before, PRUNE_LIMIT, Boolean(env.TRACES));
	if (!old.length) return 0;
	// Every key, transcript or not: a missing one isn't an error, and an upload can stop before its row says so.
	await env.TRACES?.delete(old.map(keyOf));
	await deleteTraces(access, env.DB, old.map((t) => t.id));
	return old.length;
}
