// The parts of OTLP/HTTP JSON that an exported trace uses (trace-export.ts). 64-bit integers are
// decimal strings, IDs are hex, and enums are numbers:
// https://github.com/open-telemetry/opentelemetry-proto/blob/main/docs/specification.md#json-protobuf-encoding

export type AnyValue = { stringValue: string } | { boolValue: boolean } | { intValue: string } | { doubleValue: number };

export interface KeyValue {
	key: string;
	value: AnyValue;
}

export interface OtlpSpan {
	/** 32 hex digits. */
	traceId: string;
	/** 16 hex digits. */
	spanId: string;
	parentSpanId?: string;
	name: string;
	/** 1 is internal, 3 a client's call. */
	kind: 1 | 3;
	startTimeUnixNano: string;
	endTimeUnixNano: string;
	attributes: KeyValue[];
	/** 2 is an error. Absent when there was none. */
	status?: { code: 2 };
}

/** `ExportTraceServiceRequest`. */
export interface OtlpTraces {
	resourceSpans: { resource: { attributes: KeyValue[] }; scopeSpans: { scope: { name: string }; spans: OtlpSpan[] }[] }[];
}
