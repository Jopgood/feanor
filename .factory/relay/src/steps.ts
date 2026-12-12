// Step traces (hosted mode), in D1's `steps` table: one row per finished run of a stage, and task
// budget raises, in D1's `budgets` table: one row per tracking issue.
//
//   POST /runner/trace   a StepRecord (runner/schemas/step.ts)   stores it for the calling repository
//   GET /runner/steps?issue=<tracking issue>                     {steps, budget_usd} of the calling repository's task
//   POST /runner/budget  {issue, budget_usd}                     stores the requester's raise for the task
//
// The caller is authenticated by runner.ts; `repo` is its token's repository, lowercased, so a
// repository writes and reads only its own steps. Only a repository with the GitHub App installed
// stores steps: the console shows no other. The console API reads them with `stepsFor`.
import { StepRecord } from "../../runner/schemas/step.ts";
import { parseBody } from "./body.ts";
import { all, first } from "./db.ts";
import { AnyRow, BudgetRow, StepRow } from "./schemas/d1.ts";
import { RunnerBudget } from "./schemas/runner.ts";
import type { Env } from "./types/env.ts";

const text = (s: string, status = 200) => new Response(s, { status });

/** A task's steps, oldest first. */
export const stepsFor = (env: Env, repo: string, issue: number): Promise<StepRecord[]> =>
	all(
		StepRow,
		env.DB.prepare(
			`SELECT issue, linear, stage, run_url, preset, worker, model, effort, budget_usd, cost_usd, started_at, duration_ms, result, questions
			FROM steps WHERE repo = ? AND issue = ? ORDER BY started_at, id`,
		).bind(repo.toLowerCase(), issue),
		"steps",
	);

/** The requester's budget raise for a task, or null. */
export const budgetFor = async (env: Env, repo: string, issue: number): Promise<number | null> =>
	(await first(BudgetRow, env.DB.prepare("SELECT budget_usd FROM budgets WHERE repo = ? AND issue = ?").bind(repo.toLowerCase(), issue), "budgets"))?.budget_usd ?? null;

const installed = async (env: Env, repo: string): Promise<boolean> =>
	(await first(AnyRow, env.DB.prepare("SELECT 1 AS x FROM installations WHERE repo = ?").bind(repo), "installations")) !== null;

const json = (body: string): unknown => {
	try {
		return JSON.parse(body);
	} catch {
		return undefined;
	}
};

export async function handleTrace(env: Env, repo: string, body: string): Promise<Response> {
	const data = json(body);
	if (data === undefined) return text("bad request", 400);
	const s = parseBody(StepRecord, data, "runner trace");
	if (!(await installed(env, repo))) return text("the GitHub App is not installed on this repository", 403);
	await env.DB.prepare(
		`INSERT INTO steps (repo, issue, linear, stage, run_url, preset, worker, model, effort, budget_usd, cost_usd, started_at, duration_ms, result, questions)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(repo, s.issue, s.linear, s.stage, s.run_url, s.preset, s.worker, s.model, s.effort, s.budget_usd, s.cost_usd, s.started_at, s.duration_ms, s.result, s.questions)
		.run();
	return text("ok");
}

export async function handleSteps(request: Request, env: Env, repo: string): Promise<Response> {
	const raw = new URL(request.url).searchParams.get("issue") ?? "";
	const issue = Number(raw);
	if (!/^\d+$/.test(raw) || !Number.isSafeInteger(issue) || issue < 1) return text("bad request", 400);
	return Response.json({ steps: await stepsFor(env, repo, issue), budget_usd: await budgetFor(env, repo, issue) });
}

export async function handleBudget(env: Env, repo: string, body: string): Promise<Response> {
	const data = json(body);
	if (data === undefined) return text("bad request", 400);
	const b = parseBody(RunnerBudget, data, "runner budget");
	if (!(await installed(env, repo))) return text("the GitHub App is not installed on this repository", 403);
	await env.DB.prepare(
		`INSERT INTO budgets (repo, issue, budget_usd, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (repo, issue) DO UPDATE SET budget_usd = excluded.budget_usd, updated_at = excluded.updated_at`,
	)
		.bind(repo, b.issue, b.budget_usd, new Date().toISOString())
		.run();
	return text("ok");
}
