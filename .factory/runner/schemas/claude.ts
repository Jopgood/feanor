// What the runner reads back from `claude -p --output-format stream-json`.
import * as z from "zod";
import { StageOutputs } from "./state.ts";

/** Any stream-json line: only its `type` is read, to find the result line. */
export const StreamLine = z.looseObject({ type: z.string() });

/** The final `{"type":"result"}` line. */
export const ResultLine = z.looseObject({
	type: z.literal("result"),
	result: z.string().optional(),
	total_cost_usd: z.number().optional(),
	is_error: z.boolean().optional(),
});
export type ResultLine = z.infer<typeof ResultLine>;

/** The ```json block that ends the worker's final reply. */
export const ResultBlock = z.looseObject({
	next: z.string(),
	outputs: StageOutputs.nullish(),
	message: z.string().nullish(),
});
export type ResultBlock = z.infer<typeof ResultBlock>;
