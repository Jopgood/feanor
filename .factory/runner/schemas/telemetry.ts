// Claude Code's telemetry: the OTLP/HTTP JSON body of `POST /v1/logs`. Only the fields the runner reads.
import * as z from "zod";

/** OTLP writes a 64-bit integer as a string or a number. */
export const OtlpValue = z.looseObject({
	stringValue: z.string().optional(),
	intValue: z.union([z.string(), z.number()]).optional(),
	doubleValue: z.number().optional(),
});

export const OtlpLogs = z.looseObject({
	resourceLogs: z.array(
		z.looseObject({
			scopeLogs: z.array(
				z.looseObject({
					logRecords: z.array(z.looseObject({ attributes: z.array(z.looseObject({ key: z.string(), value: OtlpValue })).default([]) })).default([]),
				}),
			).default([]),
		}),
	).default([]),
});
export type OtlpLogs = z.infer<typeof OtlpLogs>;
