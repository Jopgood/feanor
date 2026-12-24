// A task's step traces (`steps`: one row per finished run of a stage, posted by the runner) and its
// budget raise (`budgets`: one row per tracking issue). Repositories are stored lowercase.
import type { StepRecord } from "../../../runner/schemas/step.ts";
import { all, first } from "../db.ts";
import { BudgetRow, StepRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import { mustSee, repoWhere } from "./access.ts";

/** A task's steps, oldest first. */
export function stepsFor(access: Access, db: D1Database, repo: string, issue: number): Promise<StepRecord[]> {
	const scope = repoWhere(access);
	return all(
		StepRow,
		db.prepare(
			`SELECT issue, linear, stage, run_url, preset, worker, model, effort, budget_usd, cost_usd, started_at, duration_ms, result, questions, trace_id
			FROM steps WHERE repo = ? AND issue = ? AND (${scope.sql}) ORDER BY started_at, id`,
		).bind(repo.toLowerCase(), issue, ...scope.params),
		"steps",
	);
}

/** The requester's budget raise for a task, or null. */
export async function budgetFor(access: Access, db: D1Database, repo: string, issue: number): Promise<number | null> {
	const scope = repoWhere(access);
	const row = await first(BudgetRow, db.prepare(`SELECT budget_usd FROM budgets WHERE repo = ? AND issue = ? AND (${scope.sql})`).bind(repo.toLowerCase(), issue, ...scope.params), "budgets");
	return row?.budget_usd ?? null;
}

/** Stores one finished run of a stage for `repo`. */
export async function saveStep(access: Access, db: D1Database, repo: string, s: StepRecord): Promise<void> {
	mustSee(access, repo);
	await db
		.prepare(
			`INSERT INTO steps (repo, issue, linear, stage, run_url, preset, worker, model, effort, budget_usd, cost_usd, started_at, duration_ms, result, questions, trace_id)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(repo.toLowerCase(), s.issue, s.linear, s.stage, s.run_url, s.preset, s.worker, s.model, s.effort, s.budget_usd, s.cost_usd, s.started_at, s.duration_ms, s.result, s.questions, s.trace_id ?? null)
		.run();
}

/** Stores the requester's raise of a task's budget; a newer one replaces the older. */
export async function saveBudget(access: Access, db: D1Database, repo: string, issue: number, budgetUsd: number, at: string): Promise<void> {
	mustSee(access, repo);
	await db
		.prepare(
			`INSERT INTO budgets (repo, issue, budget_usd, updated_at) VALUES (?, ?, ?, ?)
			ON CONFLICT (repo, issue) DO UPDATE SET budget_usd = excluded.budget_usd, updated_at = excluded.updated_at`,
		)
		.bind(repo.toLowerCase(), issue, budgetUsd, at)
		.run();
}
