// What the runner keeps of one stage run (specs/run-traces.md): its spans and its totals.

export type SpanType = "stage" | "turn" | "tool" | "subagent";
export type TraceStatus = "ok" | "failed" | "interrupted";

/** Token counts. `null` is a count that couldn't be read, never a guess. */
export interface Tokens {
	input_tokens: number | null;
	cache_read_tokens: number | null;
	cache_write_tokens: number | null;
	output_tokens: number | null;
}

export interface Span extends Tokens {
	/** The order in the trace; 0 is the stage. */
	seq: number;
	/** The parent's `seq`, always lower than this one; null for the stage. */
	parent: number | null;
	type: SpanType;
	name: string;
	/** The message ID of a turn, or the tool_use ID of a tool call or subagent. */
	ref: string | null;
	/** Epoch ms. */
	started_at: number;
	duration_ms: number;
	model: string | null;
	cost_usd: number | null;
	error: boolean;
	input_preview: string | null;
	output_preview: string | null;
	/** The transcript lines (0-based) that hold its content. */
	lines: number[];
}

/** One trace: the stage's totals. */
export interface Trace extends Tokens {
	id: string;
	issue: number;
	/** The Actions run; traces of the same run share it. */
	run_id: string;
	stage: string;
	model: string;
	status: TraceStatus;
	started_at: number;
	duration_ms: number;
	cost_usd: number | null;
	/** Requests that belong to no turn, such as compaction ("Other requests"). */
	other_cost_usd: number | null;
	/** Spans left out over the limit. */
	spans_dropped: number;
}

/** The spans file in the run's artifact. */
export interface TraceSpans {
	trace: Trace;
	spans: Span[];
}

/** The files of a trace being captured, in the trace folder. */
export interface TraceFiles {
	/** Written before the stage starts and removed once the trace is handled. */
	header: string;
	/** `claude`'s output as it arrived, unredacted. */
	transcript: string;
	/** The `api_request` events, one per line. */
	events: string;
}

/** What `runClaude` needs to know about the trace it captures. */
export interface CaptureOptions {
	issue?: number;
	/** `traces.images` in factory.yaml. */
	images?: boolean;
	/** The trace folder; `traceDir()` by default. */
	dir?: string;
}

/** A value the job holds, and the name its replacement shows. */
export interface Secret {
	name: string;
	value: string;
}

export interface Telemetry {
	/** The endpoint for `claude`, on 127.0.0.1. */
	url: string;
	close: () => void;
}
