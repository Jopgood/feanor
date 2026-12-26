// A stage's `outcomes` and `comments` outputs, asked for by the section outcomes.ts adds to its prompt.
import * as z from "zod";

const text = z.string().nullish();

export const StageOutcome = z.looseObject({ finding: z.string(), outcome: z.enum(["wrong", "unimportant", "fixed"]), comment: text, commit: text, note: text });
export type StageOutcome = z.infer<typeof StageOutcome>;

export const StageAnswer = z.looseObject({ comment: z.string(), result: z.enum(["changed", "unchanged"]), note: text, commit: text });
export type StageAnswer = z.infer<typeof StageAnswer>;
