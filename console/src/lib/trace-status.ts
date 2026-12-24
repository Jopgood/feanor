import type { TraceStatus } from "../data/traces.ts";

/** How a stage's end reads: on the trace page, and for a cut-off stage in the Steps table. */
export const TRACE_STATUS: Record<TraceStatus, { label: string; tone: "green" | "amber" | "red" }> = {
	ok: { label: "Finished", tone: "green" },
	failed: { label: "Failed", tone: "red" },
	interrupted: { label: "Interrupted", tone: "amber" },
};
