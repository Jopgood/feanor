// The budget check before each run (budget.ts).
import type { TaskState } from "../schemas/state.ts";
import type { BudgetCheck } from "./gates.ts";
import type { Log, RelayOptions } from "./io.ts";

export interface BudgetGateInput {
	issue: number;
	stage: string;
	state: Pick<TaskState, "thread" | "runs" | "cost_usd">;
	/** The blueprint's `budget_usd`, or null when off. */
	budget: number | null;
	/** True when the runner reports to a relay: spend is read from it, and raises are stored in it. */
	viaRelay: boolean;
	relay?: RelayOptions;
	warn?: Log;
}

/** What stops a stage before it runs. */
export interface BudgetStop {
	message: string;
	options: { label: string; reply: string }[] | null;
	/** True when the requester chose to stop the task. */
	end: boolean;
}

/** The check's numbers, and the stop when the stage must not run. */
export interface BudgetGate {
	check: BudgetCheck;
	stop: BudgetStop | null;
}
