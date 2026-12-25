// `GET /api/repos/:owner/:repo/traces/:id` and its transcript (specs/run-traces.md): what happened
// inside one stage run. The spans come first; the transcript, which can be large, is asked for when a
// span is first opened, then stays in the cache so the next spans open at once.
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { get, getText, repoApi } from "./client.ts";
import { keys } from "./keys.ts";

export const TraceStatus = z.enum(["ok", "failed", "interrupted"]);
export type TraceStatus = z.infer<typeof TraceStatus>;

/** A count or cost that couldn't be read is null, never a guess. */
const total = z.number().nullable();
const tokens = { input_tokens: total, cache_read_tokens: total, cache_write_tokens: total, output_tokens: total };

/** A trace in a list: another stage of the same run, or a stage of a task that was cut off. */
export const TraceSummary = z.looseObject({
	id: z.string(),
	issue: z.number(),
	run_id: z.string(),
	run_url: z.string(),
	stage: z.string(),
	model: z.string(),
	status: TraceStatus,
	/** Epoch ms. */
	started_at: z.number(),
	duration_ms: z.number(),
	cost_usd: total,
});
export type TraceSummary = z.infer<typeof TraceSummary>;

export const Span = z.looseObject({
	...tokens,
	/** The order in the trace; 0 is the stage. */
	seq: z.number(),
	/** The parent's `seq`; null for the stage. */
	parent: z.number().nullable(),
	type: z.enum(["stage", "turn", "tool", "subagent"]),
	name: z.string(),
	/** The message ID of a turn, or the tool_use ID of a tool call or subagent. */
	ref: z.string().nullable(),
	/** Epoch ms. */
	started_at: z.number(),
	duration_ms: z.number(),
	model: z.string().nullable(),
	cost_usd: total,
	error: z.boolean(),
	input_preview: z.string().nullable(),
	output_preview: z.string().nullable(),
	/** The transcript lines (0-based) that hold its content. */
	lines: z.array(z.number()),
});
export type Span = z.infer<typeof Span>;

export const Trace = z.looseObject({
	...TraceSummary.shape,
	...tokens,
	/** Requests that belong to no turn, such as compaction. */
	other_cost_usd: total,
	/** Spans left out over the limit. */
	spans_dropped: z.number(),
	/** Null when the full transcript isn't stored: the relay has no bucket, or the upload failed. */
	transcript_bytes: z.number().nullable(),
});
export type Trace = z.infer<typeof Trace>;

export const TraceView = z.looseObject({
	trace: Trace,
	spans: z.array(Span),
	/** The other traces of the same Actions run, oldest first. */
	run: z.array(TraceSummary),
});
export type TraceView = z.infer<typeof TraceView>;

/** A stored trace doesn't change, so it isn't polled; the run's other stages can still arrive, so it goes stale. */
export const traceQuery = (repo: string, id: string) =>
	queryOptions({
		queryKey: keys.repo(repo).trace(id),
		queryFn: ({ signal }) => get(repoApi(repo, "traces", id), TraceView, signal),
		staleTime: 60_000,
		retry: false,
	});

/** The transcript's lines, unparsed: a span reads only its own (`src/lib/trace-content.ts`). */
export const transcriptQuery = (repo: string, id: string) =>
	queryOptions({
		queryKey: keys.repo(repo).transcript(id),
		// The relay sends the stored gzip with `Content-Encoding: gzip`, so the browser has unpacked it by here.
		queryFn: async ({ signal }) => (await getText(repoApi(repo, "traces", id, "transcript"), signal)).split("\n"),
		staleTime: Number.POSITIVE_INFINITY,
		structuralSharing: false,
		retry: false,
	});
