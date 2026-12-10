// Step tracing: one record per finished run of a stage, posted to the relay's
// `POST /runner/trace`. Without a relay no traces are written.
import type { StepRecord } from "./schemas/step.ts";
import type { TraceInput } from "./types/task.ts";

/**
 * The record for one finished run. `result` is the route taken, `wait` or `failed`;
 * `questions` is 1 only when the stage waited with a question (a failed run's retry prompt is none).
 */
export function stepRecord({ issue, linear, stage, runUrl, settings, run, next }: TraceInput): StepRecord {
	return {
		issue,
		linear: linear ?? null,
		stage,
		run_url: runUrl,
		preset: settings.preset,
		worker: settings.worker,
		model: settings.model,
		effort: settings.effort,
		budget_usd: settings.budget_usd,
		cost_usd: run.cost,
		started_at: run.started_at,
		duration_ms: run.duration_ms,
		result: run.failed ? "failed" : next,
		questions: !run.failed && next === "wait" ? 1 : 0,
	};
}
