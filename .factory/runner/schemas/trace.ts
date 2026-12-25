// One stage run's trace (specs/run-traces.md): the files it is captured in (trace-capture.ts), which
// the final workflow step reads back, and the trace itself, which the runner posts to the relay
// (`POST /runner/spans`) and the relay stores in D1.
import * as z from "zod";

/** `<trace id>.json`. Without `status`, the stage was cut off. */
export const TraceHeader = z.looseObject({
	id: z.uuid(),
	issue: z.number().int().nonnegative(),
	run_id: z.string(),
	stage: z.string(),
	model: z.string(),
	/** Epoch ms. */
	started_at: z.number(),
	/** Whether images are kept. */
	images: z.boolean(),
	/** `claude`'s process group, so the final step can end one that is still writing. */
	pid: z.number().int().positive().optional(),
	ended_at: z.number().optional(),
	status: z.enum(["ok", "failed"]).optional(),
});
export type TraceHeader = z.infer<typeof TraceHeader>;

const count = z.number().nullable();

/** One API request, from Claude Code's `api_request` event. A field that couldn't be read is null. */
export const ApiRequest = z.looseObject({
	/** `event.sequence`: the same event delivered twice has the same one. */
	sequence: count,
	request_id: z.string().nullable(),
	/** When the request ended, epoch ms. */
	ended_at: z.number(),
	duration_ms: z.number(),
	input_tokens: count,
	cache_read_tokens: count,
	cache_write_tokens: count,
	output_tokens: count,
	cost_usd: count,
});
export type ApiRequest = z.infer<typeof ApiRequest>;

export const SpanType = z.enum(["stage", "turn", "tool", "subagent"]);
export type SpanType = z.infer<typeof SpanType>;
export const TraceStatus = z.enum(["ok", "failed", "interrupted"]);
export type TraceStatus = z.infer<typeof TraceStatus>;

/** A trace keeps its first spans, up to this many. */
export const MAX_SPANS = 5000;
/** The longest a span's name and previews are. */
export const MAX_PREVIEW = 200;

const total = z.number().nonnegative().nullable();
const whole = z.number().int().nonnegative();

/** Token counts. `null` is a count that couldn't be read, never a guess. */
const tokens = { input_tokens: total, cache_read_tokens: total, cache_write_tokens: total, output_tokens: total };
export interface Tokens {
	input_tokens: number | null;
	cache_read_tokens: number | null;
	cache_write_tokens: number | null;
	output_tokens: number | null;
}

export const Span = z.looseObject({
	...tokens,
	/** The order in the trace; 0 is the stage. */
	seq: whole,
	/** The parent's `seq`, always lower than this one; null for the stage. */
	parent: whole.nullable(),
	type: SpanType,
	name: z.string().max(MAX_PREVIEW),
	/** The message ID of a turn, or the tool_use ID of a tool call or subagent. */
	ref: z.string().max(500).nullable(),
	/** Epoch ms. */
	started_at: whole,
	duration_ms: whole,
	model: z.string().max(200).nullable(),
	cost_usd: total,
	error: z.boolean(),
	input_preview: z.string().max(MAX_PREVIEW).nullable(),
	output_preview: z.string().max(MAX_PREVIEW).nullable(),
	/** The transcript lines (0-based) that hold its content. */
	lines: z.array(whole),
});
export type Span = z.infer<typeof Span>;

/** One trace: the stage's totals. */
export const Trace = z.looseObject({
	...tokens,
	id: z.uuid(),
	issue: whole,
	/** The Actions run; traces of the same run share it. The relay takes it from the OIDC token instead. */
	run_id: z.string(),
	stage: z.string().min(1).max(100),
	model: z.string().max(200),
	status: TraceStatus,
	started_at: whole,
	duration_ms: whole,
	cost_usd: total,
	/** Requests that belong to no turn, such as compaction ("Other requests"). */
	other_cost_usd: total,
	/** Spans left out over the limit. */
	spans_dropped: whole,
});
export type Trace = z.infer<typeof Trace>;

/** `POST /runner/spans`, and the spans file in the run's artifact. */
export const TraceSpans = z.looseObject({
	trace: Trace,
	spans: z
		.array(Span)
		.min(1)
		.max(MAX_SPANS)
		.refine((all) => all.every((s, i) => s.seq === i && (i === 0 ? s.parent === null : s.parent !== null && s.parent < i)), "must be in order, each after its parent"),
});
export type TraceSpans = z.infer<typeof TraceSpans>;
