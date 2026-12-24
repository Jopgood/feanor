// What an OTLP receiver answers (trace-export.ts).
import * as z from "zod";

/** `ExportTraceServiceResponse`: a 200 can still have refused spans. An int64 comes as a string or a number. */
export const ExportResponse = z.looseObject({
	partialSuccess: z.looseObject({ rejectedSpans: z.coerce.number().optional() }).nullish(),
});
export type ExportResponse = z.infer<typeof ExportResponse>;
