// The lines of `claude -p --output-format stream-json` that spans are built from (spans.ts). A line
// of any other shape adds no span.
import * as z from "zod";

export const ContentBlock = z.looseObject({
	type: z.string(),
	text: z.string().optional(),
	thinking: z.string().optional(),
	/** `tool_use` */
	id: z.string().optional(),
	name: z.string().optional(),
	input: z.unknown().optional(),
	/** `tool_result` */
	tool_use_id: z.string().optional(),
	content: z.unknown().optional(),
	is_error: z.boolean().nullish(),
});
export type ContentBlock = z.infer<typeof ContentBlock>;

const tokens = z.number().nullish();

export const TranscriptLine = z.looseObject({
	type: z.string(),
	subtype: z.string().optional(),
	/** ISO 8601: `assistant` and `user` lines have `timestamp`, the others `written_at`. */
	timestamp: z.string().optional(),
	written_at: z.string().optional(),
	uuid: z.string().optional(),
	parent_tool_use_id: z.string().nullish(),
	request_id: z.string().nullish(),
	message: z
		.looseObject({
			id: z.string().optional(),
			model: z.string().optional(),
			content: z.union([z.string(), z.array(ContentBlock)]).optional(),
			usage: z.looseObject({ input_tokens: tokens, cache_read_input_tokens: tokens, cache_creation_input_tokens: tokens }).nullish(),
		})
		.optional(),
	/** An `assistant` line that stands for a failed request. */
	error: z.unknown().optional(),
	/** `system` lines about a subagent: `task_started` and `task_notification`. */
	tool_use_id: z.string().nullish(),
	is_backgrounded: z.boolean().optional(),
	status: z.string().optional(),
	summary: z.string().optional(),
	/** `result` */
	result: z.string().optional(),
	total_cost_usd: z.number().optional(),
	modelUsage: z
		.record(z.string(), z.looseObject({ inputTokens: tokens, outputTokens: tokens, cacheReadInputTokens: tokens, cacheCreationInputTokens: tokens }))
		.optional(),
	/** `feanor.stage`, the runner's own first line. */
	prompt: z.string().optional(),
});
export type TranscriptLine = z.infer<typeof TranscriptLine>;
