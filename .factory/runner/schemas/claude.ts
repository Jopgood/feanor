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

/** A choice offered with a question: what it shows, and the reply it sends. */
export const ResultOption = z.looseObject({ label: z.string(), reply: z.string() });
export type ResultOption = z.infer<typeof ResultOption>;

/** The ```json block that ends the worker's final reply. */
export const ResultBlock = z.looseObject({
	next: z.string(),
	outputs: StageOutputs.nullish(),
	message: z.string().nullish(),
	// Options are a convenience: malformed ones are dropped, not the whole result.
	options: z.array(ResultOption).nullish().catch(undefined),
});
export type ResultBlock = z.infer<typeof ResultBlock>;
