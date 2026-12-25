import type { TaskDetail, TaskStep } from "../data/steps.ts";
import type { TraceSummary } from "../data/traces.ts";
import { duration } from "./format.ts";

/** A task's totals: cost, time and questions, summed over its steps. */
export function stepTotals(steps: Pick<TaskStep, "cost_usd" | "duration_ms" | "questions">[]) {
	return steps.reduce(
		(t, s) => ({ cost: t.cost + s.cost_usd, ms: t.ms + s.duration_ms, questions: t.questions + s.questions }),
		{ cost: 0, ms: 0, questions: 0 },
	);
}

/** 61000 → "1m 1s"; anything under a second but above zero reads "1s". */
export const stepTime = (ms: number): string => duration(Math.max(ms > 0 ? 1 : 0, Math.round(ms / 1000)));

/** 1.5 → "$1.50"; a cost under half a cent reads "<$0.01". */
export const usd = (n: number): string => (n > 0 && n < 0.005 ? "<$0.01" : `$${n.toFixed(2)}`);

/** How a step's result reads: a route is "→ handoff"; `end`, `wait`, `failed` and gates read as words. */
export function resultLabel(result: string): { label: string; tone: "green" | "amber" | "red" | "grey" } {
	if (result === "failed") return { label: "Failed", tone: "red" };
	if (result === "wait") return { label: "Waited", tone: "amber" };
	if (result.startsWith("gate:")) return { label: `Gate: ${result.slice(5)}`, tone: "amber" };
	if (result === "end") return { label: "Done", tone: "green" };
	return { label: `→ ${result}`, tone: "grey" };
}

/** A row of the Steps table: a finished step, or a stage that was cut off, which has a trace and no step. */
export type StepRow = { kind: "step"; step: TaskStep } | { kind: "interrupted"; trace: TraceSummary };

/** The steps and the interrupted traces together, in the order they started. */
export function stepRows({ steps, interruptedTraces }: Pick<TaskDetail, "steps" | "interruptedTraces">): StepRow[] {
	const stepped = new Set(steps.map((s) => s.trace.id));
	const rows: StepRow[] = [
		...steps.map((step) => ({ kind: "step" as const, step })),
		...interruptedTraces.filter((t) => !stepped.has(t.id)).map((trace) => ({ kind: "interrupted" as const, trace })),
	];
	const start = (r: StepRow) => (r.kind === "step" ? Date.parse(r.step.started_at) : r.trace.started_at);
	return rows.toSorted((a, b) => start(a) - start(b));
}

/** Why a step's trace can't be opened, or null when it can. */
export const noTraceLabel = (status: TaskStep["trace"]["status"]): string | null => (status === "stored" ? null : status === "expired" ? "Trace expired" : "No trace");
