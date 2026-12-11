// The task budget (specs/blueprint-harness.md, behaviors 21–24 and 29): before each run, the
// runner reads the task's cost so far and the stage's estimate from the relay (`GET /runner/steps`)
// and stops before running when they would go over. A reply of "raise the budget to $N" stores the
// raise in the relay (`POST /runner/budget`) and lets the stage run. Without a relay, the cost is the
// state's `cost_usd`, the estimate is $0, and a raise lasts for the job only.
import { budgetMessage, budgetOptions, isStop, overBudget, parseBudgetRaise, replyTo } from "./gates.ts";
import { oidcToken, relayUrl, report } from "./report.ts";
import { parse } from "./schemas/parse.ts";
import { StepsResponse } from "./schemas/relay.ts";
import type { StepRecord } from "./schemas/step.ts";
import type { RunEntry } from "./schemas/state.ts";
import type { BudgetGate, BudgetGateInput } from "./types/budget.ts";
import type { BudgetCheck, TaskSpend } from "./types/gates.ts";
import type { RelayOptions } from "./types/io.ts";

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The task's cost so far and the stage's estimate from the issue's step records. Only the records of
 * this task's runs count, so a follow-up task on the same issue starts again from $0. The estimate is
 * the stage's highest cost among them, or $0 the first time.
 */
export function taskSpend(steps: readonly StepRecord[], runs: readonly RunEntry[], stage: string): Pick<TaskSpend, "spent" | "estimate"> {
	const urls = new Set(runs.map((r) => (typeof r === "string" ? r : r.url)));
	const mine = steps.filter((s) => urls.has(s.run_url));
	return {
		spent: mine.reduce((sum, s) => sum + s.cost_usd, 0),
		estimate: Math.max(0, ...mine.filter((s) => s.stage === stage).map((s) => s.cost_usd)),
	};
}

/** Reads the issue's step records and budget raise from the relay. Throws on failure. */
export async function readSpend(issue: number, { env = process.env, fetchFn = fetch }: RelayOptions = {}): Promise<StepsResponse> {
	const url = relayUrl(env);
	const token = await oidcToken(url, env, fetchFn);
	const r = await fetchFn(`${url}/runner/steps?issue=${issue}`, { headers: { Authorization: `Bearer ${token}` } });
	if (!r.ok) throw new Error(`relay /runner/steps: ${r.status} ${(await r.text()).slice(0, 200)}`);
	return parse(StepsResponse, await r.json(), "relay /runner/steps response");
}

const usd = (n: number): string => `$${n.toFixed(2)}`;

/**
 * The budget check before a run of `stage`. With no budget it passes. Otherwise it reads the spend
 * (through the relay when there is one), and when the run could go over, it looks at the requester's
 * reply since the stage last posted: a raise above the spend is stored and the stage runs, "stop"
 * stops the task, and anything else asks again.
 */
export async function budgetGate({ issue, stage, state, budget, viaRelay, relay = {}, warn = console.log }: BudgetGateInput): Promise<BudgetGate> {
	if (budget === null) return { check: { spent: state.cost_usd ?? 0, estimate: 0, budget: null }, stop: null };
	let spend: TaskSpend = { spent: state.cost_usd ?? 0, estimate: 0, raised: null };
	if (viaRelay)
		try {
			const r = await readSpend(issue, relay);
			const s = taskSpend(r.steps, state.runs ?? [], stage);
			// A trace that failed to post is still in the state's running total, so never count less than that.
			spend = { spent: Math.max(s.spent, state.cost_usd ?? 0), estimate: s.estimate, raised: r.budget_usd ?? null };
		} catch (e) {
			warn(`::warning::Reading the task's spend from the relay failed, so the budget uses the state's cost and a $0 estimate: ${errorText(e)}`);
		}
	const check: BudgetCheck = { spent: spend.spent, estimate: spend.estimate, budget: Math.max(budget, spend.raised ?? 0) };
	if (!overBudget(check.spent, check.estimate, check.budget)) return { check, stop: null };

	const reply = replyTo(state, stage);
	const raise = reply === null ? null : parseBudgetRaise(reply);
	// A raise already stored is not a new reply.
	if (raise !== null && raise !== spend.raised) {
		if (raise <= check.spent) return { check, stop: { message: budgetMessage(stage, check, raise), options: budgetOptions(check), end: false } };
		if (viaRelay)
			await report("budget", { issue, budget_usd: raise }, relay).catch((e: unknown) =>
				warn(`::warning::Storing the budget raise failed, so it lasts for this job only: ${errorText(e)}`),
			);
		return { check: { ...check, budget: raise }, stop: null };
	}
	if (reply !== null && isStop(reply))
		return {
			check,
			stop: {
				message: `Stopped before \`${stage}\`, at ${usd(check.spent)} of a ${usd(check.budget ?? 0)} budget. Reply "raise the budget to $N" to go on from \`${stage}\`.`,
				options: null,
				end: true,
			},
		};
	return { check, stop: { message: budgetMessage(stage, check), options: budgetOptions(check), end: false } };
}
