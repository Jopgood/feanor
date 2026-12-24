// Step records (hosted mode), in D1's `steps` table: one row per finished run of a stage, and task
// budget raises, in D1's `budgets` table: one row per tracking issue.
//
//   POST /runner/trace   a StepRecord (runner/schemas/step.ts)   stores it for the calling repository
//   GET /runner/steps?issue=<tracking issue>                     {steps, budget_usd} of the calling repository's task
//   POST /runner/budget  {issue, budget_usd}                     stores the requester's raise for the task
//
// The caller is authenticated by runner.ts, which passes its `run` access: the token's repository,
// lowercased, so a repository writes and reads only its own steps. Only a repository with the
// GitHub App installed stores steps: the console shows no other. The SQL is in data/tasks.ts.
import { StepRecord } from "../../runner/schemas/step.ts";
import { parseBody } from "./body.ts";
import { isInstalled } from "./data/installations.ts";
import { budgetFor, saveBudget, saveStep, stepsFor } from "./data/tasks.ts";
import { RunnerBudget } from "./schemas/runner.ts";
import type { RunAccess } from "./types/access.ts";
import type { Env } from "./types/env.ts";

const text = (s: string, status = 200) => new Response(s, { status });

const json = (body: string): unknown => {
	try {
		return JSON.parse(body);
	} catch {
		return undefined;
	}
};

export async function handleTrace(env: Env, access: RunAccess, body: string): Promise<Response> {
	const data = json(body);
	if (data === undefined) return text("bad request", 400);
	const s = parseBody(StepRecord, data, "runner trace");
	if (!(await isInstalled(access, env.DB, access.repo))) return text("the GitHub App is not installed on this repository", 403);
	await saveStep(access, env.DB, access.repo, s);
	return text("ok");
}

export async function handleSteps(request: Request, env: Env, access: RunAccess): Promise<Response> {
	const raw = new URL(request.url).searchParams.get("issue") ?? "";
	const issue = Number(raw);
	if (!/^\d+$/.test(raw) || !Number.isSafeInteger(issue) || issue < 1) return text("bad request", 400);
	return Response.json({ steps: await stepsFor(access, env.DB, access.repo, issue), budget_usd: await budgetFor(access, env.DB, access.repo, issue) });
}

export async function handleBudget(env: Env, access: RunAccess, body: string): Promise<Response> {
	const data = json(body);
	if (data === undefined) return text("bad request", 400);
	const b = parseBody(RunnerBudget, data, "runner budget");
	if (!(await isInstalled(access, env.DB, access.repo))) return text("the GitHub App is not installed on this repository", 403);
	await saveBudget(access, env.DB, access.repo, b.issue, b.budget_usd, new Date().toISOString());
	return text("ok");
}
