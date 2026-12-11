// What Claude Code sends a `PreToolUse` hook on stdin (hooks/block-merge.ts).
import * as z from "zod";

export const PreToolUseInput = z.looseObject({
	tool_name: z.string().optional(),
	cwd: z.string().optional(),
	tool_input: z.looseObject({ command: z.string().optional() }).optional(),
});
export type PreToolUseInput = z.infer<typeof PreToolUseInput>;
