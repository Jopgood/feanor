// What the runner needs to capture one stage run (specs/run-traces.md). Its spans and totals, which
// the relay stores, are in schemas/trace.ts.
import type { Env } from "./io.ts";

/** The files of a trace being captured, in the trace folder. */
export interface TraceFiles {
	/** Written before the stage starts and removed once the trace is handled. */
	header: string;
	/** `claude`'s output as it arrived, unredacted. */
	transcript: string;
	/** The `api_request` events, one per line. */
	events: string;
}

/** What `runClaude` needs to know about the trace it captures. */
export interface CaptureOptions {
	issue?: number;
	/** `traces.images` in factory.yaml. */
	images?: boolean;
	/** The trace folder; `traceDir()` by default. */
	dir?: string;
}

/** How a review's run differs from any other (review-run.ts). */
export interface RunOptions extends CaptureOptions {
	/** `claude`'s working directory; the runner's own by default. */
	cwd?: string;
	/** Changes the environment `claude` gets. */
	env?: (env: Env) => Env;
	/** The file for `--agents`. */
	agents?: string;
	/** The settings file with the hooks, instead of `HOOK_SETTINGS`. */
	hookSettings?: string;
	/** Takes token files away for as long as `claude` runs; it returns what puts them back. */
	hideTokens?: () => () => void;
}

/** A value the job holds, and the name its replacement shows. */
export interface Secret {
	name: string;
	value: string;
}

export interface Telemetry {
	/** The endpoint for `claude`, on 127.0.0.1. */
	url: string;
	close: () => void;
}
