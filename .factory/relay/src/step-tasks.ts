// A spec's delivery steps as tasks of their own, whatever the task's origin (specs/integrations.md,
// behavior 9). The core creates each step's tracking issue and its `step_tasks` row, then the
// origin's integration mirrors them where it can (`mirrorSteps`). A step starts in the console
// (`stepRequest`) or in its origin, like other tasks.
//
//   POST /runner/steps  {issue, spec?, steps}   creates the steps of the task `issue`; asked again, only what is missing
import { parse } from "../../runner/schemas/parse.ts";
import type { TaskState } from "../../runner/schemas/state.ts";
import { readState } from "../../runner/state.ts";
import { GITHUB, githubOrigin, originOf, saveOrigin } from "./data/origins.ts";
import { addStepTask, setStepMirror, stepTasks } from "./data/step-tasks.ts";
import { StatusError } from "./errors.ts";
import { integrations } from "./integrations/index.ts";
import { errorData, logIn } from "./log.ts";
import { CONSOLE, consoleOrigin } from "./new-task.ts";
import type { StepTaskRow } from "./schemas/d1.ts";
import { CreatedSubIssue, IssueText, PullRequest, StepIssuesQuery } from "./schemas/github.ts";
import type { StepsBody } from "./schemas/runner.ts";
import { taskPullRequest } from "./task-pr.ts";
import type { Access } from "./types/access.ts";
import type { GitHubClient, StepTaskView, TaskStatus, TaskView } from "./types/api.ts";
import type { Env } from "./types/env.ts";
import type { CallContext, FactoryEvent, Origin, RowLink, StepTask, TrackingIssue } from "./types/integration.ts";
import type { StepsCreated } from "./types/steps.ts";

/** GitHub's limits on an issue's title and, with room for the lines above it, its text. */
const MAX_TITLE = 256;
const MAX_DESCRIPTION = 60_000;

const issueUrl = (repo: string, issue: number): string => `https://github.com/${repo}/issues/${issue}`;

/** A step's tracking issue: what its own run needs, so triage sends it straight to implement. */
export function stepBody(parent: number, step: Pick<StepTask, "description" | "spec">, index: number, total: number): string {
	return [
		`Step ${index + 1} of ${total} of #${parent}.`,
		`The spec is approved${step.spec ? `: \`${step.spec}\`` : ""}. Implement only this step, in its own pull request. It needs no new spec.`,
		(step.description ?? "").trim().slice(0, MAX_DESCRIPTION),
	]
		.filter(Boolean)
		.join("\n\n");
}

/** A step's page in the origin it is mirrored in, or null when it has only its tracking issue. */
function mirrorOf(env: Env, repo: string, row: StepTaskRow): RowLink | null {
	if (!row.origin || !row.origin_url) return null;
	const link = integrations(env).get(row.origin)?.describe({ integration: row.origin, repo, issue: row.issue, url: row.origin_url });
	return link?.url ? link : null;
}

/**
 * Creates the steps of `body.issue`'s spec: a tracking issue and a row for each, then their mirrors in
 * the task's origin. Asking again for the same spec's steps makes only what is missing, and another
 * spec's steps come after them. A failed mirror is told in `mirror_error`: the steps are there all the
 * same, and start in the console. `at` is the console's address.
 */
export async function createSteps(call: CallContext, gh: GitHubClient, repo: string, body: StepsBody, at: string): Promise<StepsCreated> {
	const { env, access, scope } = call;
	const parent = body.issue;
	const spec = body.spec ?? null;
	const read = () => stepTasks(access, env.DB, repo, parent);
	const all = await read();
	const known = all.filter((r) => r.spec === spec);
	let last = Math.max(0, ...all.map((r) => r.step));
	const steps: (StepTask & { issue: TrackingIssue })[] = [];
	for (const [i, asked] of body.steps.entries()) {
		const step = { title: asked.title.trim().slice(0, MAX_TITLE), description: asked.description, spec: body.spec };
		const row = known[i];
		if (row) {
			steps.push({ ...step, title: row.title, issue: { number: row.issue, url: issueUrl(repo, row.issue) }, ref: row.external_ref });
			continue;
		}
		try {
			const r = await gh.send(`/repos/${repo}/issues`, { method: "POST", body: { title: step.title, body: stepBody(parent, step, i, body.steps.length) } });
			const { id, number, html_url } = parse(CreatedSubIssue, await r.json(), "GitHub created issue");
			await addStepTask(access, env.DB, repo, { parent_issue: parent, step: ++last, issue: number, title: step.title, spec });
			steps.push({ ...step, issue: { id, number, url: html_url } });
		} catch (e) {
			logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: `Couldn't create the tracking issue of step ${i + 1} of ${repo} #${parent}`, data: errorData("runner steps", e) });
			throw new StatusError(502, `step ${i + 1}'s tracking issue couldn't be created`);
		}
	}
	const mirror_error = await mirror(call, repo, parent, steps);
	const rows = new Map((await read()).map((r) => [r.issue, r]));
	return {
		steps: steps.map(({ title, issue }, i) => {
			const row = rows.get(issue.number);
			const link = row ? mirrorOf(env, repo, row) : null;
			return { step: i + 1, title, identifier: link?.label ?? `#${issue.number}`, url: link?.url ?? issue.url, issue: issue.number };
		}),
		console: taskPage(at, repo, parent),
		...(mirror_error === null ? {} : { mirror_error }),
	};
}

/** A task's page in the console at `at`. */
export const taskPage = (at: string, repo: string, issue: number): string => `${at}/r/${repo}/tasks/${issue}`;

/** Mirrors the steps in the task's origin when it can, and gives why it couldn't, or null. Each mirror is the step's own origin from then on. */
async function mirror(call: CallContext, repo: string, parent: number, steps: (StepTask & { issue: TrackingIssue })[]): Promise<string | null> {
	const { env, access, scope } = call;
	const origin = (await originOf(access, env.DB, repo, parent)) ?? githubOrigin(repo, parent);
	const integration = integrations(env).get(origin.integration);
	if (!integration?.can.steps || !integration.mirrorSteps) return null;
	try {
		await integration.mirrorSteps(call, origin, steps, async (made) => {
			const issue = steps[made.step - 1]?.issue.number;
			if (issue === undefined) throw new Error(`no step ${made.step}`);
			// So starting the step there finds this tracking issue. On GitHub the tracking issue is the origin.
			if (origin.integration !== GITHUB)
				await saveOrigin(access, env.DB, { integration: origin.integration, repo, issue, ref: made.ref, session: null, thread: null, account: origin.account, url: made.url });
			await setStepMirror(access, env.DB, repo, issue, made.ref);
		});
		return null;
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: `Not every step of ${repo} #${parent} is mirrored in ${integration.displayName}`, data: errorData("mirror steps", e) });
		return `${integration.displayName}: ${e instanceof StatusError ? e.message : "the steps couldn't be mirrored"}`;
	}
}

// ---------- the console's list ----------

/** What the list needs of the steps' tracking issues: their saved task and the pull requests that close them. */
const stepIssuesQuery = (issues: number[]): string =>
	`query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${issues
		.map((n) => `i${n}:issue(number:${n}){state comments(first:30){nodes{databaseId body}} closedByPullRequestsReferences(first:10,includeClosedPrs:true){nodes{number url merged repository{nameWithOwner}}}}`)
		.join(" ")}}}`;

/** A step's pull request, and whether it merged: one that closes its tracking issue, else the one its task reports. */
async function stepPull(gh: GitHubClient, repo: string, linked: { number: number; url: string; merged: boolean }[], state: Pick<TaskState, "outputs"> | null): Promise<StepTaskView["pr"]> {
	const merged = linked.find((p) => p.merged);
	if (merged) return merged;
	const own = state && taskPullRequest(state, repo);
	if (!own) return linked.at(-1) ?? null;
	const same = linked.find((p) => p.number === own.n);
	if (same) return same;
	// A pull request that names no issue to close: only itself says whether it merged.
	const pr = parse(PullRequest, await gh.json(`/repos/${repo}/pulls/${own.n}`), `GitHub pull request #${own.n}`);
	return { number: own.n, url: own.url, merged: pr.merged === true };
}

/** The steps under the task `parent`, in order, and which can start now. `tasks` are the repository's, and `status` reads one from its state. */
export async function stepTaskViews(env: Env, access: Access, gh: GitHubClient, repo: string, parent: number, tasks: TaskView[], status: (state: TaskState) => TaskStatus): Promise<StepTaskView[]> {
	const rows = await stepTasks(access, env.DB, repo, parent);
	if (!rows.length) return [];
	const [owner, name] = repo.split("/");
	const answer = parse(StepIssuesQuery, await gh.json("/graphql", { method: "POST", body: { query: stepIssuesQuery(rows.map((r) => r.issue)), variables: { owner, name } } }), "GitHub step issues query");
	const issues = answer.data?.repository;
	// An issue that is gone is null, with an error of its own; without any there is nothing to read.
	if (!issues) throw new StatusError(502, `GitHub: ${answer.errors?.[0]?.message ?? "no answer for the steps"}`);
	const read = await Promise.all(
		rows.map(async (row) => {
			const issue = issues[`i${row.issue}`];
			const task = tasks.find((t) => t.issue === row.issue);
			const saved = readState((issue?.comments.nodes ?? []).map((c) => ({ id: c.databaseId, body: c.body })))?.state ?? null;
			const linked = (issue?.closedByPullRequestsReferences?.nodes ?? []).filter((p) => p.repository.nameWithOwner.toLowerCase() === repo.toLowerCase());
			return {
				row,
				status: task?.status ?? (saved && status(saved)),
				pr: await stepPull(gh, repo, linked.map(({ number, url, merged }) => ({ number, url, merged })), task ?? saved),
				open: issue?.state === "OPEN",
			};
		}),
	);
	return read.map(({ row, status, pr, open }, i): StepTaskView => {
		const before = read.slice(0, i).findLast((r) => r.row.spec === row.spec);
		const begun = status !== null || row.started_at !== null || pr?.merged === true;
		const blocked = begun ? null : !open ? "Its issue is closed." : before && !before.pr?.merged ? `Starts once step ${before.row.step}'s pull request has merged.` : null;
		return { step: row.step, issue: row.issue, title: row.title, url: issueUrl(repo, row.issue), origin: mirrorOf(env, repo, row), status, pr, startable: !begun && blocked === null, blocked };
	});
}

/**
 * The event that starts a step from the console, or asks again for one whose run never started. The
 * step's origin is its mirror. Without one it is where its parent talks: its tracking issue for a task
 * from GitHub, else the console.
 */
export async function stepRequest(env: Env, access: Access, gh: GitHubClient, repo: string, row: StepTaskRow, author: string): Promise<FactoryEvent> {
	const { issue } = row;
	const text = parse(IssueText, await gh.json(`/repos/${repo}/issues/${issue}`), `GitHub issue #${issue}`);
	let origin: Origin | null = await originOf(access, env.DB, repo, issue);
	if (!origin && (await originOf(access, env.DB, repo, row.parent_issue)) === null) origin = githubOrigin(repo, issue);
	if (!origin) {
		const here = consoleOrigin(repo, issue);
		await saveOrigin(access, env.DB, here);
		origin = here;
	}
	const link = mirrorOf(env, repo, row);
	return {
		kind: "requested",
		origin,
		via: origin.integration === CONSOLE ? null : CONSOLE,
		author,
		text: "",
		attachments: [],
		item: { label: link?.label ?? `#${issue}`, url: link?.url ?? text.html_url, title: text.title, description: text.body ?? "", author },
	};
}
