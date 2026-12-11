// Step traces (hosted mode), in D1's `steps` table: one row per finished run of a stage.
//
//   POST /runner/trace   a StepRecord (runner/schemas/step.ts)   stores it for the calling repository
//   GET /runner/steps?issue=<tracking issue>                     {steps} of the calling repository's task
//
// The caller is authenticated by runner.ts; `repo` is its token's repository, lowercased, so a
// repository writes and reads only its own steps. Only a repository with the GitHub App installed
// stores steps: the console shows no other. The console API reads them with `stepsFor`.
import { StepRecord } from "../../runner/schemas/step.ts";
import { parseBody } from "./body.ts";
import { all, first } from "./db.ts";
import { AnyRow, StepRow } from "./schemas/d1.ts";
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

export async function handleTrace(env: Env, repo: string, body: string): Promise<Response> {
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return text("bad request", 400);
	}
	const s = parseBody(StepRecord, json, "runner trace");
	const installed = await first(AnyRow, env.DB.prepare("SELECT 1 AS x FROM installations WHERE repo = ?").bind(repo), "installations");
	if (!installed) return text("the GitHub App is not installed on this repository", 403);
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
	return Response.json({ steps: await stepsFor(env, repo, issue) });
}
