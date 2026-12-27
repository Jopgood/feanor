// What the relay sends about run traces (traces.ts), and what it looks them up by.
import type { Span, Trace } from "../../../runner/schemas/trace.ts";
import type { TraceSummaryRow } from "../schemas/d1.ts";

/** A `stage.finished` row of the activity log, as its trace is looked up. `at` is epoch ms. */
export interface StageRow {
	id: string;
	/** Lowercase. */
	repo: string;
	run_id: string;
	stage: string;
	at: number;
}

/** A trace in a list: another stage of the same run, or a stage of a task that was cut off. */
export type TraceSummary = TraceSummaryRow & { run_url: string };

/** `GET /api/repos/:owner/:repo/traces/:id`. Times are epoch ms. */
export interface TraceView {
	trace: Trace & {
		/** `owner/name`, lowercase. */
		repo: string;
		run_url: string;
		/** The compressed size of the transcript; null when its full content isn't stored. */
		transcript_bytes: number | null;
	};
	spans: Span[];
	/** The other traces of the same Actions run, oldest first. */
	run: TraceSummary[];
}

/**
 * The trace of a step, a review, an outcome or an answered comment. `expired` when it is older than the
 * retention period; `missing` when there is none: from before traces, or its upload failed.
 */
export interface StepTrace {
	id: string | null;
	status: "stored" | "expired" | "missing";
}
