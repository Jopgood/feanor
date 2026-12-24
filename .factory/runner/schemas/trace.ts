// The files a trace is captured in (trace-capture.ts). The final workflow step reads them back.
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
