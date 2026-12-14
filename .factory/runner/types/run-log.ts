// The runner's activity-log rows (run-log.ts), as `POST /runner/activity` takes them. The relay
// writes each row's message and level, and takes the repository and run from the OIDC token.
import type { Env, FetchFn, Log } from "./io.ts";

export type RunLogKind = "run.started" | "run.finished" | "stage.started" | "stage.finished" | "gate.blocked" | "budget.blocked";

export interface RunLogEntry {
	kind: RunLogKind;
	/** The tracking issue. */
	issue: number;
	stage?: string;
	/** Whether the stage failed, for `stage.finished`. */
	failed?: boolean;
	duration_ms?: number;
	cost_usd?: number;
	/** The kind's own fields (the relay's src/types/activity.ts checks them). */
	data?: Record<string, string | number>;
}

export interface RunLogOptions {
	env?: Env;
	fetchFn?: FetchFn;
	warn?: Log;
	/** How long one post may take before it is given up. */
	timeoutMs?: number;
	retryDelayMs?: number;
}
