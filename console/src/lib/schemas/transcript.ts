// The transcript lines a span's content is read from: `claude`'s stream, redacted by the runner
// (`.factory/runner/schemas/transcript.ts` has the fields the runner builds spans from).
import { z } from "zod";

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
	/** `image` */
	source: z.looseObject({ type: z.string(), media_type: z.string().optional(), data: z.string().optional() }).optional(),
});
export type ContentBlock = z.infer<typeof ContentBlock>;

export const TranscriptLine = z.looseObject({
	type: z.string(),
	subtype: z.string().optional(),
	parent_tool_use_id: z.string().nullish(),
	message: z.looseObject({ content: z.union([z.string(), z.array(ContentBlock)]).optional() }).optional(),
	/** `task_notification`, a background subagent's end. */
	tool_use_id: z.string().nullish(),
	summary: z.string().optional(),
	result: z.string().optional(),
	/** `feanor.stage`, the runner's own first line. */
	prompt: z.string().optional(),
});
export type TranscriptLine = z.infer<typeof TranscriptLine>;
