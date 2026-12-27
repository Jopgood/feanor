// Console API: read task state and runs from GitHub, and send the factory's
// `factory-event` and `github-review` repository_dispatch events. The GitHub token stays in the Worker.
//
// Every request needs a console session (console-session.ts), from which `handleApi` builds the
// request's one `user` access (data/user-access.ts) before any route runs. Repositories live under
// `/api/repos/:owner/:repo/...`; a repository not in `access.repos` is a 404, for reads and actions
// alike. `/api/tasks?scope=all` fans out over them.
// `/api/activity` is the activity log in the data-table-filters list shape, and `/api/activity/schema`
// its table manifest (activity-api.ts); both see only the session's repositories.
import { isPresetName, mergeBlueprint, presetName, presetPath } from "../../runner/blueprint.ts";
import { AutomationMeta, Blueprint, FactoryFile, WorkerMeta } from "../../runner/schemas/blueprint.ts";
import { parse } from "../../runner/schemas/parse.ts";
import type { TaskState } from "../../runner/schemas/state.ts";
import { readState, runEntries } from "../../runner/state.ts";
import { parse as parseYaml } from "../../runner/yaml.ts";
import { activityApi } from "./activity-api.ts";
import { BodyError, parseBody } from "./body.ts";
import { readConsoleSession } from "./console-session.ts";
import { appJwt, githubAuth } from "./config.ts";
import { userAccess } from "./data/user-access.ts";
import { GITHUB, githubOrigin, issuesFrom, originOf } from "./data/origins.ts";
import { markStepStarted, repoStepTasks, stepTaskOf, stepTasks, unmarkStepStarted } from "./data/step-tasks.ts";
import { stepsFor } from "./data/tasks.ts";
import { listIntegrations } from "./connections-api.ts";
import { dispatchFor, dispatchRow } from "./dispatch.ts";
import { errorText, StatusError } from "./errors.ts";
import { errorData, log, logIn } from "./log.ts";
import { integrations } from "./integrations/index.ts";
import { askAgain, CONSOLE, createTask, pendingState } from "./new-task.ts";
import { handleProjects, sameOrigin } from "./projects.ts";
import { ActionBody, AutomationFrontmatter, NewTaskBody, OutcomeBody, Trigger, WorkerFrontmatter } from "./schemas/api.ts";
import {
	CheckRuns,
	ContentsDir,
	ErrorBody,
	PullRequest,
	Reviews,
	TasksQuery,
	ThreadsQuery,
	WorkflowRuns,
} from "./schemas/github.ts";
import { readReviews, setOutcome } from "./reviews-api.ts";
import { stepRequest, stepTaskViews } from "./step-tasks.ts";
import { taskPullRequest } from "./task-pr.ts";
import { tracesApi, withTraces } from "./traces.ts";
import type { CheckRun, Review, TaskIssue, WorkflowRun } from "./schemas/github.ts";
import type {
	AutomationView,
	BlueprintView,
	CallOptions,
	FactoryDefaults,
	GitHubClient,
	IssueSummary,
	PullRequestPanel,
	RunView,
	StageSegment,
	StepTaskView,
	TaskDetail,
	TaskOriginView,
	TaskStatus,
	TaskView,
} from "./types/api.ts";
import type { StepTaskRow } from "./schemas/d1.ts";
import type { Access, UserAccess } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { AuthFn } from "./types/config.ts";
import type { Env } from "./types/env.ts";
import type { FetchFn } from "./types/fetch.ts";
import type { FactoryEvent, Integration, Origin } from "./types/integration.ts";
import { uploadsApi } from "./uploads.ts";

const WORKFLOW_NAME = "factory";
const ACTIVE = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);
const RUN_NAME = /^factory #(\d+|-) (.+)$/;
const MAX_TEXT = 10_000;
const TASK_TTL_MS = 8_000;
const FILE_TTL_MS = 60_000;
const TOKEN_TTL_MS = 30 * 60_000; // installation tokens last an hour

/** An answer with a status and a message for the console. projects.ts throws the base class. */
export class ApiError extends StatusError {}

/** What GitHub answered, with its status, so a reader can tell a missing file from a failure. */
export class GitHubError extends ApiError {
	readonly upstream: number;
	constructor(upstream: number, message: string) {
		super(502, message);
		this.upstream = upstream;
	}
}
const missing = (e: unknown): boolean => e instanceof GitHubError && e.upstream === 404;

// ---------- pure helpers (covered by api.test.ts) ----------

/** `factory #9 linear-comment` → { issue: 9, event: "linear-comment" }. */
export function parseRunName(name: string | null | undefined): { issue: number | null; event: string } | null {
	const m = RUN_NAME.exec(name ?? "");
	return m ? { issue: m[1] === "-" ? null : Number(m[1]), event: m[2] ?? "" } : null;
}

export function runStatus(run: Pick<WorkflowRun, "status" | "conclusion">): string {
	if (run.status !== "completed") return run.status === "in_progress" ? "running" : "queued";
	if (run.conclusion === "success") return "success";
	if (run.conclusion === "cancelled") return "cancelled";
	if (run.conclusion === "skipped") return "skipped";
	return "failed";
}

const runId = (url: string) => /\/runs\/(\d+)/.exec(url)?.[1] ?? null;

/** Done, running, failed or waiting; a task with no run and no wait died. */
export function deriveStatus(state: TaskState, activeRun: boolean): { status: TaskStatus; error?: string } {
	if (state.done) return { status: "done" };
	if (activeRun) return { status: "running" };
	if (state.stopped) return { status: "failed", error: "Stopped from the console" };
	if (state.failed) return { status: "failed", error: state.failed.error };
	if (state.waiting) return { status: "waiting" };
	return { status: "failed", error: "The run died before the stage finished." };
}

/** One segment per blueprint stage: done, waiting, running, failed or pending. */
export function stageProgress(stages: string[], state: TaskState, status: TaskStatus): StageSegment[] {
	const current = state.failed?.stage ?? state.waiting ?? state.next;
	let reached = true;
	return stages.map((name): StageSegment => {
		if (state.done) return { stage: name, status: name in (state.outputs ?? {}) ? "done" : "pending" };
		if (name === current) {
			reached = false;
			return { stage: name, status: status === "failed" ? "failed" : status };
		}
		return { stage: name, status: reached ? "done" : "pending" };
	});
}

const field = (text: string | undefined, name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(text ?? "")?.[1]?.trim();

/** What a console task asked for: the text in the request the runner saved, before the lines it adds itself. */
const askedIn = (request: string): string | null => /^Requested by [^\n]+:\n\n([\s\S]*?)\n\nURL: [^\n]*\nGitHub tracking issue: /.exec(request)?.[1]?.trim() || null;

/** Where a task was asked from. Its request names the item's address, which the integration checks before it is a link. */
function originView(registry: ReadonlyMap<string, Integration>, repo: string, issue: number, state: TaskState): TaskOriginView {
	const integration = state.origin?.integration ?? GITHUB;
	const known = registry.get(integration);
	const row = known?.describe({ integration, repo, issue, url: field(state.request, "URL") ?? null });
	return { integration, name: known?.displayName ?? state.origin?.displayName ?? integration, label: row?.label ?? null, url: row?.url ?? null };
}

/** Integrations whose tasks are their tracking issue, with no ID of their own; there the requester is a GitHub login. */
const ON_GITHUB = new Set([GITHUB, CONSOLE]);

export function taskView(registry: ReadonlyMap<string, Integration>, repo: string, issue: IssueSummary, state: TaskState, activeRun: boolean, stages: string[] = [], pending = false): TaskView {
	const { status, error } = deriveStatus(state, activeRun);
	const stage = state.failed?.stage ?? state.waiting ?? state.next;
	const lastWait = [...(state.thread ?? [])].reverse().find((t) => t.from?.startsWith("factory/"));
	return {
		issue: issue.number,
		title: issue.title,
		url: issue.url,
		updatedAt: issue.updatedAt,
		status,
		error,
		stage,
		origin: originView(registry, repo, issue.number, state),
		requester: /^Requested by (.+?) in /.exec(state.request ?? "")?.[1] ?? field(state.request, "author")?.replace(/^@/, "") ?? null,
		request: state.origin?.integration === CONSOLE ? askedIn(state.request ?? "") : null,
		pending,
		thread: state.thread ?? [],
		question: status === "waiting" ? (lastWait?.text ?? null) : null,
		outputs: state.outputs ?? {},
		runs: runEntries(state),
		costUsd: state.cost_usd ?? 0,
		progress: stageProgress(stages, state, status),
	};
}

/** A definition file's frontmatter, checked with `schema`, and its body. */
function frontmatter<S extends Parameters<typeof parse>[0]>(schema: S, text: string, source: string) {
	const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
	const meta = parse(schema, (m ? parseYaml(m[1] ?? "") : null) ?? {}, `${source} frontmatter`);
	return { meta, body: m ? (m[2] ?? "") : text };
}

export function parseAutomation(id: string, text: string): AutomationView {
	const { meta, body } = frontmatter(AutomationFrontmatter, text, `automations/${id}`);
	const trigger = parse(Trigger, meta.triggers?.[0] ?? {}, `automations/${id} trigger`);
	return {
		id,
		name: meta.displayName ?? id,
		provider: trigger.provider ?? null,
		event: trigger.event ?? null,
		enabled: meta.enabled !== false,
		description: body.trim().split("\n")[0] ?? "",
	};
}

// ---------- GitHub I/O ----------

function client(token: string, fetchImpl: FetchFn, defaults: FactoryDefaults | null = null, report?: GitHubClient["report"]): GitHubClient {
	const call = async (path: string, { method = "GET", body, accept }: CallOptions = {}) => {
		const r = await fetchImpl(`https://api.github.com${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: accept ?? "application/vnd.github+json",
				"Content-Type": "application/json",
				"User-Agent": "feanor-console",
			},
			body: body ? JSON.stringify(body) : undefined,
		});
		if (!r.ok) {
			// Say what GitHub said, never the token.
			const detail = await r.text().catch(() => "");
			let msg: unknown = detail;
			try {
				msg = ErrorBody.parse(JSON.parse(detail)).message ?? detail;
			} catch {}
			throw new GitHubError(r.status, `GitHub ${r.status}: ${String(msg).slice(0, 200)}`);
		}
		return r;
	};
	return {
		json: async (path, opts) => (await call(path, opts)).json(),
		text: async (path) => (await call(path, { accept: "application/vnd.github.raw+json" })).text(),
		send: (path, opts) => call(path, opts),
		defaults,
		report,
	};
}

/**
 * A client for `repo` with Feanor's own `.factory/` behind the repository's: TEMPLATE_REPO at
 * TEMPLATE_REF, which the setup pull request's files come from. Feanor's own repository has none.
 */
async function repoClient(env: Env, access: Access, repo: string, auth: AuthFn, fetchImpl: FetchFn, ctx?: ExecutionContext): Promise<GitHubClient> {
	const token = await tokenOrError(env, access, repo, auth, ctx);
	const report = (where: string, e: unknown) =>
		log(env, ctx, { level: "warn", source: "console", kind: "error", outcome: "failed", repo, message: `Couldn't read ${where} for ${repo}`, data: errorData(where, e) });
	const tpl = env.TEMPLATE_REPO || "Jopgood/feanor";
	if (tpl.toLowerCase() === repo.toLowerCase()) return client(token, fetchImpl, null, report);
	// Signed-in reads, as in setup-pr.ts: TEMPLATE_TOKEN, else the App's token on Feanor's
	// repository, else this repository's, which can read a public one.
	let made: Promise<GitHubClient> | null = null;
	const make = async () => {
		const t = env.TEMPLATE_TOKEN || (await tokenFor(env, access, tpl, auth).catch(() => null)) || token;
		return client(t, fetchImpl);
	};
	return client(token, fetchImpl, { repo: tpl, ref: env.TEMPLATE_REF || "main", client: () => (made ??= make()) }, report);
}

/**
 * A repository's `.factory/` read as the runner reads it (`makeResolver` in run-stage.ts): a file
 * is the repository's when it has one, else Feanor's, and a folder lists both. A repository added
 * through the console has only `factory.yaml`, so its presets, workers and automations are Feanor's.
 */
function factoryFiles(gh: GitHubClient, repo: string) {
	const d = gh.defaults ?? null;
	const theirs = (p: string) => (d ? `/repos/${d.repo}/contents/.factory/${p}?ref=${encodeURIComponent(d.ref)}` : "");
	const folders = async (g: GitHubClient, path: string, source: string) =>
		parse(ContentsDir, await g.json(path), source).filter((e) => e.type === "dir").map((e) => e.name);
	const fromDefaults = async <T>(read: (g: GitHubClient) => Promise<T>, fallback: T): Promise<T> => {
		if (!d) return fallback;
		try {
			return await read(await d.client());
		} catch (e) {
			if (!missing(e)) gh.report?.("Feanor's .factory defaults", e);
			return fallback;
		}
	};
	return {
		/** The file at `.factory/<p>`: the repository's, else Feanor's. */
		file: async (p: string): Promise<string> => {
			try {
				return await gh.text(`/repos/${repo}/contents/.factory/${p}`);
			} catch (e) {
				if (!d || !missing(e)) throw e;
				return (await d.client()).text(theirs(p));
			}
		},
		/** The folders in `.factory/<p>`, the repository's first; a root without the folder has none. */
		folders: async (p: string): Promise<string[]> => {
			const mine = await folders(gh, `/repos/${repo}/contents/.factory/${p}`, `${repo} .factory/${p}`).catch((e: unknown) => {
				if (missing(e)) return [];
				throw e;
			});
			const defaults = await fromDefaults((g) => folders(g, theirs(p), `${d?.repo} .factory/${p}`), []);
			return [...new Set([...mine, ...defaults])];
		},
		/** Feanor's `factory.yaml`, which the runner merges under the repository's; none when it can't be read. */
		defaultsFactory: () =>
			fromDefaults(async (g) => parse(FactoryFile, parseYaml(await g.text(theirs("factory.yaml"))) ?? {}, `${d?.repo} factory.yaml`), null),
	};
}

const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ttl: number, load: () => Promise<T>, now: number = Date.now()): Promise<T> {
	const hit = cache.get(key);
	// Each key always holds what its own `load` returned, so the type is the caller's.
	if (hit && now - hit.at < ttl) return hit.value as T;
	const value = await load();
	cache.set(key, { at: now, value });
	return value;
}
export const clearCache = (): void => {
	cache.clear();
	tokens.clear();
};

const tokens = new Map<string, { at: number; token: string }>();
/** A token for `repo`, reused for a while so the console doesn't mint one per request. */
async function tokenFor(env: Env, access: Access, repo: string, auth: AuthFn): Promise<string> {
	const hit = tokens.get(repo);
	if (hit && Date.now() - hit.at < TOKEN_TTL_MS) return hit.token;
	const { token } = await auth(env, access, repo);
	if (!token) throw new ApiError(500, "No GitHub credentials for the Worker (the GitHub App).");
	tokens.set(repo, { at: Date.now(), token });
	return token;
}

const TASKS_QUERY = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){
issues(first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title url updatedAt createdAt state
comments(first:30){nodes{databaseId body}}}}}}`;

/**
 * The factory's runs, found by workflow name rather than file: a called workflow has no runs of
 * its own, so they belong to the caller (`factory.yml` in other repositories, `factory-self.yml`
 * in Feanor's), and both are named `factory`. A caller's `run-name` replaces the name on each run.
 */
async function listRuns(gh: GitHubClient, repo: string): Promise<WorkflowRun[]> {
	const d = parse(WorkflowRuns, await gh.json(`/repos/${repo}/actions/runs?per_page=100`), "GitHub workflow runs");
	return (d.workflow_runs ?? []).filter((r) => r.name === WORKFLOW_NAME || parseRunName(r.name));
}

/** Cancels the factory's active runs for `issue` in `repo`, returns how many. A stop's own run names no issue (`dispatchFor`), or is a `console-stop` from before that. */
export async function cancelRuns(gh: GitHubClient, repo: string, issue: number | null): Promise<number> {
	let cancelled = 0;
	for (const run of await listRuns(gh, repo)) {
		const n = parseRunName(run.name);
		if (ACTIVE.has(run.status ?? "") && n?.issue === issue && n.event !== "console-stop") {
			await gh.send(`/repos/${repo}/actions/runs/${run.id}/cancel`, { method: "POST" });
			cancelled++;
		}
	}
	return cancelled;
}

/** A client with a bare token, for the hosted relay. */
export const githubClient = (token: string, fetchImpl: FetchFn = fetch): GitHubClient => client(token, fetchImpl);

/** Cancels runs with a bare token, for the hosted relay. */
export const cancelRunsWith = (token: string, repo: string, issue: number | null, fetchImpl: FetchFn = fetch): Promise<number> =>
	cancelRuns(client(token, fetchImpl), repo, issue);

async function loadBlueprint(gh: GitHubClient, repo: string): Promise<BlueprintView> {
	const { file, folders, defaultsFactory } = factoryFiles(gh, repo);
	// Every repository has its own factory.yaml, so it's read from the repository alone.
	const mine = parse(FactoryFile, parseYaml(await gh.text(`/repos/${repo}/contents/.factory/factory.yaml`)) ?? {}, `${repo} factory.yaml`);
	const factory = { ...(await defaultsFactory()), ...mine };
	// The runner merges the blueprint over its preset, found in either root. An unknown preset
	// (the runner stops on one) shows the blueprint as written.
	const name = presetName(factory.blueprint);
	const presetText = isPresetName(name) ? await file(presetPath(name)).catch(() => null) : null;
	const bp = presetText === null
		? (factory.blueprint ?? {})
		: mergeBlueprint(parse(Blueprint, parseYaml(presetText) ?? {}, `${repo} ${presetPath(name)}`), factory.blueprint);
	const stages = await Promise.all(
		Object.entries(bp.stages ?? {}).map(async ([name, s]) => ({
			name,
			worker: s.worker ?? bp.worker,
			inputs: s.inputs ?? "",
			outputs: s.outputs ?? "",
			routes: (typeof s.to === "string" ? [{ stage: s.to }] : (s.to ?? [])).map((r) => ({
				stage: r.stage,
				when: r.when ?? "",
			})),
			instructions: typeof s.prompt === "object"
				? await file(s.prompt.file).catch(() => "")
				: (s.prompt ?? ""),
		})),
	);
	const workers = await Promise.all(
		(await folders("workers")).map(async (name) => {
			const text = await file(`workers/${name}/worker.md`).catch(() => "");
			const { meta, body } = frontmatter(WorkerFrontmatter, text, `workers/${name}`);
			return {
				name,
				model: meta.model ?? factory.agentDefaults?.model ?? null,
				description: meta.description ?? "",
				instructions: body.trim(),
			};
		}),
	);
	return { name: factory.name, start: bp.start?.to, defaultWorker: bp.worker, stages, workers };
}

async function loadAutomations(gh: GitHubClient, repo: string): Promise<AutomationView[]> {
	const { file, folders } = factoryFiles(gh, repo);
	return Promise.all(
		(await folders("automations")).map(async (name) => parseAutomation(name, await file(`automations/${name}/automation.md`))),
	);
}

async function loadTasks(env: Env, access: Access, gh: GitHubClient, repo: string): Promise<TaskView[]> {
	const [owner, name] = repo.split("/");
	const [data, runs, blueprint, asked, steps] = await Promise.all([
		gh.json("/graphql", { method: "POST", body: { query: TASKS_QUERY, variables: { owner, name } } }).then((d) =>
			parse(TasksQuery, d, "GitHub tasks query"),
		),
		listRuns(gh, repo),
		// The stages only draw each task's progress: a blueprint that can't be read leaves it empty.
		cached(`${repo}:blueprint`, FILE_TTL_MS, () => loadBlueprint(gh, repo)).catch((e: unknown) => {
			gh.report?.("the blueprint", e);
			return null;
		}),
		// Tasks from New task show before their first run saves a state.
		issuesFrom(access, env.DB, CONSOLE, repo).catch((e: unknown): number[] => {
			gh.report?.("the tasks asked in the console", e);
			return [];
		}),
		repoStepTasks(access, env.DB, repo).catch((e: unknown): StepTaskRow[] => {
			gh.report?.("the steps", e);
			return [];
		}),
	]);
	if (data.errors) throw new ApiError(502, `GitHub: ${data.errors[0]?.message ?? "GraphQL error"}`);
	const active = new Set(
		runs
			.filter((r) => ACTIVE.has(r.status ?? ""))
			.map((r) => parseRunName(r.name))
			.filter((n) => n?.issue && n.event !== "console-stop")
			.map((n) => n?.issue),
	);
	const stages = blueprint?.stages.map((s) => s.name) ?? [];
	const registry = integrations(env);
	const tasks: TaskView[] = [];
	const nodes: TaskIssue[] = data.data?.repository?.issues?.nodes ?? [];
	for (const issue of nodes) {
		const saved = readState(
			issue.comments.nodes.map((c) => ({ id: c.databaseId, body: c.body })),
		);
		if (saved) tasks.push(taskView(registry, repo, issue, saved.state, active.has(issue.number), stages));
		// Closing the issue drops a task that never started.
		else if (issue.state !== "CLOSED") {
			const step = steps.find((s) => s.issue === issue.number);
			// A step shows only under its parent (stepTaskViews) until it is started.
			if (step ? step.started_at === null : !asked.includes(issue.number)) continue;
			const since = step?.started_at ? { number: issue.number, createdAt: new Date(step.started_at).toISOString() } : issue;
			const from = step && { integration: step.origin ?? GITHUB, url: step.origin_url };
			const { state, running } = pendingState(since, active.has(issue.number), blueprint?.start ?? stages[0] ?? "first", Date.now(), from);
			tasks.push(taskView(registry, repo, issue, state, running, stages, true));
		}
	}
	return tasks;
}

const tasksOf = (env: Env, access: Access, gh: GitHubClient, repo: string): Promise<TaskView[]> => cached(`${repo}:tasks`, TASK_TTL_MS, () => loadTasks(env, access, gh, repo));

async function listRunViews(env: Env, access: Access, gh: GitHubClient, repo: string): Promise<RunView[]> {
	const [runs, tasks] = await Promise.all([listRuns(gh, repo), tasksOf(env, access, gh, repo)]);
	const stages = new Map<string, string[]>();
	for (const t of tasks)
		for (const r of t.runs) {
			const id = runId(r.url);
			if (id && r.stage) stages.set(id, [...(stages.get(id) ?? []), r.stage]);
		}
	return runs.map((r) => {
		const n = parseRunName(r.name);
		const start = Date.parse(r.run_started_at ?? r.created_at ?? "");
		const end = r.status === "completed" ? Date.parse(r.updated_at ?? "") : Date.now();
		return {
			id: r.id,
			url: r.html_url,
			status: runStatus(r),
			issue: n?.issue ?? null,
			event: n?.event ?? r.event,
			stage: [...new Set(stages.get(String(r.id)) ?? [])].join(", ") || null,
			startedAt: r.run_started_at ?? r.created_at,
			durationSec: Math.max(0, Math.round((end - start) / 1000)),
		};
	});
}

// ---------- actions ----------

const ACTIONS: Record<string, FactoryEvent["kind"]> = {
	reply: "replied",
	approve: "approved",
	retry: "retry",
	stop: "stop",
};

/** A console action's activity: where to log, and the IDs its rows get once the task is known. */
interface ActionTrace {
	env: Env;
	access: Access;
	scope: LogScope;
}

/** The task's integration and its ID there, for its activity rows. */
function taskIds({ origin }: TaskView): LogScope["ids"] {
	return ON_GITHUB.has(origin.integration) ? { integration: origin.integration } : { integration: origin.integration, external_ref: origin.label };
}

/** Sends a console dispatch to `repo`, with its `dispatch.sent` or `dispatch.failed` row. */
async function consoleDispatch(gh: GitHubClient, repo: string, issue: number, event_type: string, client_payload: Record<string, unknown>, trace: ActionTrace, event?: FactoryEvent["kind"]): Promise<void> {
	const { name, data } = dispatchRow(event_type, event);
	try {
		await gh.send(`/repos/${repo}/dispatches`, { method: "POST", body: { event_type, client_payload } });
	} catch (e) {
		const status = e instanceof GitHubError ? e.upstream : undefined;
		logIn(trace.env, trace.scope, {
			kind: "dispatch.failed", level: "error", outcome: "failed",
			message: `Couldn't dispatch ${name} to ${repo} #${issue}`,
			data: { ...data, ...(status === undefined ? {} : { status }), error: errorText(e).slice(0, 300) },
		});
		throw e;
	}
	logIn(trace.env, trace.scope, { kind: "dispatch.sent", level: "info", outcome: "ok", message: `Dispatched ${name} to ${repo} #${issue}`, data });
}

/**
 * Posts what someone answered in the console to the task's origin, so the thread there stays complete.
 * The answer is already on its way to the task, so a failure is only logged: the origin may have been
 * disconnected since, and then the task talks only in the console.
 */
async function tellOrigin({ env, access, scope }: ActionTrace, origin: Origin, text: string): Promise<void> {
	const integration = integrations(env).get(origin.integration);
	try {
		await integration?.post({ env, access, scope }, origin, { kind: "answer", text });
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: `Couldn't post a console answer to ${integration?.displayName ?? origin.integration}`, data: errorData("console answer", e) });
	}
}

/** New task: the tracking issue, then its first run. `started` is false when only the run failed: the task is there to retry. */
async function startTask(gh: GitHubClient, repo: string, access: UserAccess, body: NewTaskBody, at: string, trace: ActionTrace): Promise<{ ok: true; issue: number; started: boolean }> {
	const event = await createTask(trace.env, access, gh, repo, body, at);
	const issue = event.origin.issue ?? 0; // always set by createTask
	trace.scope.ids = { ...trace.scope.ids, integration: CONSOLE, issue };
	cache.delete(`${repo}:tasks`);
	const { event_type, client_payload } = dispatchFor(trace.env, event);
	const started = await consoleDispatch(gh, repo, issue, event_type, client_payload, trace, event.kind).then(() => true, () => false); // logged there
	return { ok: true, issue, started };
}

/**
 * Start step: the first run of a delivery step of the task `parent`, once the step before has merged.
 * Of two starts at once only one is dispatched, and a start that couldn't be is taken back.
 */
async function startStep(gh: GitHubClient, repo: string, parent: number, step: number, actor: string, trace: ActionTrace): Promise<{ ok: true; issue: number }> {
	const { env, access, scope } = trace;
	const row = (await stepTasks(access, env.DB, repo, parent)).find((s) => s.step === step);
	if (!row) throw new ApiError(404, `#${parent} has no step ${step}.`);
	const { issue } = row;
	// Read fresh, never from the cache: a step can have started a moment ago.
	const [tasks, runs] = await Promise.all([loadTasks(env, access, gh, repo), listRuns(gh, repo)]);
	const view = (await stepTaskViews(env, access, gh, repo, parent, tasks, savedStatus)).find((v) => v.step === step);
	if (view?.blocked) throw new ApiError(409, view.blocked);
	const running = runs.some((r) => ACTIVE.has(r.status ?? "") && parseRunName(r.name)?.issue === issue);
	if (!view?.startable || running) throw new ApiError(409, `Step ${step} has already started.`);
	const event = await stepRequest(env, access, gh, repo, row, actor);
	scope.ids = { ...scope.ids, issue, integration: event.origin.integration };
	if (!(await markStepStarted(access, env.DB, repo, issue, Date.now()))) throw new ApiError(409, `Step ${step} has already started.`);
	const { event_type, client_payload } = dispatchFor(env, event);
	try {
		await consoleDispatch(gh, repo, issue, event_type, client_payload, trace, event.kind);
	} catch (e) {
		await unmarkStepStarted(access, env.DB, repo, issue);
		throw e;
	}
	cache.delete(`${repo}:tasks`);
	cache.delete(`${repo}:delivery:${parent}`);
	return { ok: true, issue };
}

/** The status of a task too old for the list, from its saved state: no run of it is active. */
const savedStatus = (state: TaskState): TaskStatus => deriveStatus(state, false).status;

async function act(
	gh: GitHubClient,
	repo: string,
	issue: number,
	action: string,
	kind: FactoryEvent["kind"],
	body: ActionBody,
	actor: string,
	at: string,
	trace: ActionTrace,
): Promise<{ ok: true; cancelled: number }> {
	const task = (await tasksOf(trace.env, trace.access, gh, repo)).find((t) => t.issue === issue);
	if (!task) throw new ApiError(404, `#${issue} has no factory task.`);
	trace.scope.ids = { ...trace.scope.ids, ...taskIds(task) };
	const text = body.text?.trim() ?? "";
	if (action === "reply") {
		if (!text) throw new ApiError(400, "Write a reply first.");
		if (text.length > MAX_TEXT) throw new ApiError(400, "Reply is too long.");
	}
	if (action !== "reply" && task.status === "done")
		throw new ApiError(409, `#${issue} is already done.`);
	if (action === "approve" && task.status !== "waiting")
		throw new ApiError(409, `#${issue} is not waiting on you.`);
	if (action === "retry" && task.status !== "failed")
		throw new ApiError(409, `#${issue} has no failed stage to retry.`);
	if (action === "stop" && task.status !== "running")
		throw new ApiError(409, `#${issue} is not running.`);

	if (task.pending && action !== "stop") {
		if (action !== "retry") throw new ApiError(409, `#${issue} hasn't started yet.`);
		// There is no saved task to resume, so it is asked for again.
		const step = await stepTaskOf(trace.access, trace.env.DB, repo, issue);
		const again = dispatchFor(trace.env, await (step ? stepRequest(trace.env, trace.access, gh, repo, step, actor) : askAgain(gh, repo, issue, actor, at)));
		await consoleDispatch(gh, repo, issue, again.event_type, again.client_payload, trace, "requested");
		cache.delete(`${repo}:tasks`);
		return { ok: true, cancelled: 0 };
	}

	// The task keeps the origin it has; the console is only where this was typed.
	const origin: Origin = (await originOf(trace.access, trace.env.DB, repo, issue)) ?? githubOrigin(repo, issue);
	const { event_type, client_payload } = dispatchFor(trace.env, { kind, origin, via: "console", author: actor, text: action === "reply" ? text : "", attachments: [], item: null });
	await consoleDispatch(gh, repo, issue, event_type, client_payload, trace, kind);
	// Without a row for a task from elsewhere, there is nowhere to post it.
	if ((action === "reply" || action === "approve") && origin.integration === task.origin.integration) {
		const told = tellOrigin(trace, origin, `${actor} (in console): ${action === "reply" ? text : "approved"}`);
		if (trace.scope.ctx) trace.scope.ctx.waitUntil(told);
		else await told;
	}
	// Halt spend now; the stop's run marks the state so nothing restarts.
	const cancelled = action === "stop" ? await cancelRuns(gh, repo, issue) : 0;
	cache.delete(`${repo}:tasks`);
	return { ok: true, cancelled };
}

// ---------- pull request panel ----------

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const PR_TTL_MS = 8_000;
const THREADS_QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){
pullRequest(number:$n){reviewThreads(first:50){nodes{isResolved comments(first:20){nodes{
author{login} body path line originalLine url createdAt pullRequestReview{databaseId}}}}}}}}`;

export { taskPullRequest };

/**
 * The review "Send review to factory" sends: a human with write access (not a
 * bot) whose review says something. Same rule as the webhook path (specs/pr-review-resume.md).
 */
export function trustedReview(review: Review | null | undefined, hasLineComments = false): boolean {
	if (!review || review.user?.type === "Bot" || !TRUSTED.has(review.author_association ?? "")) return false;
	const state = String(review.state ?? "").toLowerCase();
	if (state === "commented" || state === "changes_requested") return true;
	return state === "approved" && (Boolean(review.body?.trim()) || hasLineComments);
}

const checkState = (c: CheckRun): "pending" | "held" | "passed" | "failed" => {
	if (c.status !== "completed") return "pending";
	if (c.conclusion === "action_required") return "held";
	return ["success", "neutral", "skipped"].includes(c.conclusion ?? "") ? "passed" : "failed";
};

const clip = (text: string, n = 240) => (text.length > n ? `${text.slice(0, n)}…` : text);

/** Trimmed pull request state for the panel. `{ pr: null }` when the task has none. */
export async function loadPullRequest(gh: GitHubClient, repo: string, task: Pick<TaskView, "outputs">): Promise<PullRequestPanel> {
	const found = taskPullRequest(task, repo);
	if (!found) return { pr: null };
	const [owner, name] = repo.split("/");
	const pr = parse(PullRequest, await gh.json(`/repos/${repo}/pulls/${found.n}`), `GitHub pull request #${found.n}`);
	const sha = pr.head?.sha;
	const [checks, runs, reviews, threads] = await Promise.all([
		gh.json(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`).then((d) => parse(CheckRuns, d, "GitHub check runs")),
		// A workflow run waiting for approval may have no check run yet.
		gh.json(`/repos/${repo}/actions/runs?head_sha=${sha}&per_page=50`).then((d) => parse(WorkflowRuns, d, "GitHub workflow runs")),
		gh.json(`/repos/${repo}/pulls/${found.n}/reviews?per_page=100`).then((d) => parse(Reviews, d, "GitHub reviews")),
		gh
			.json("/graphql", { method: "POST", body: { query: THREADS_QUERY, variables: { owner, name, n: found.n } } })
			.then((d) => parse(ThreadsQuery, d, "GitHub review threads")),
	]);
	if (threads.errors) throw new ApiError(502, `GitHub: ${threads.errors[0]?.message ?? "GraphQL error"}`);

	const checkRows: NonNullable<PullRequestPanel["checks"]> = (checks.check_runs ?? []).map((c) => ({
		name: c.name,
		state: checkState(c),
		url: c.html_url ?? c.details_url ?? null,
	}));
	for (const r of runs.workflow_runs ?? [])
		if (r.conclusion === "action_required")
			checkRows.push({ name: r.name ?? "Workflow", state: "held", url: r.html_url ?? null });

	const nodes = threads.data?.repository?.pullRequest?.reviewThreads?.nodes ?? [];
	const open = nodes.filter((t) => !t.isResolved);
	const latest = open
		.map((t) => t.comments.nodes.at(-1))
		.filter((c) => c !== undefined)
		.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
		.slice(0, 3)
		.map((c) => ({
			author: c.author?.login ?? "ghost",
			body: clip(c.body ?? ""),
			path: c.path ?? null,
			line: c.line ?? c.originalLine ?? null,
			url: c.url,
		}));
	const withLines = new Set(
		nodes.flatMap((t) => t.comments.nodes.map((c) => c.pullRequestReview?.databaseId)).filter((id) => typeof id === "number"),
	);
	const review = reviews
		.filter((r) => trustedReview(r, withLines.has(r.id)))
		.sort((a, b) => Date.parse(b.submitted_at ?? "") - Date.parse(a.submitted_at ?? ""))[0];

	return {
		pr: {
			number: found.n,
			title: pr.title,
			url: pr.html_url ?? found.url,
			state: pr.merged ? "merged" : pr.state === "closed" ? "closed" : pr.draft ? "draft" : "ready",
			head: pr.head?.ref ?? null,
			fork: Boolean(pr.head?.repo && pr.base?.repo && pr.head.repo.full_name !== pr.base.repo.full_name),
			files: pr.changed_files ?? 0,
			additions: pr.additions ?? 0,
			deletions: pr.deletions ?? 0,
		},
		checks: checkRows,
		held: checkRows.filter((c) => c.state === "held").length,
		threads: { open: open.length, latest },
		review: review
			? {
					id: review.id,
					reviewer: review.user?.login ?? "ghost",
					state: (review.state ?? "").toLowerCase(),
					submittedAt: review.submitted_at,
					url: review.html_url,
				}
			: null,
	};
}

const prOf = (gh: GitHubClient, repo: string, task: TaskView): Promise<PullRequestPanel> =>
	cached(`${repo}:pr:${task.issue}`, PR_TTL_MS, () => loadPullRequest(gh, repo, task));

/** Sends the PR's latest trusted review to the factory, as the webhook path would (`github-review`). */
async function sendReview(gh: GitHubClient, repo: string, issue: number, trace: ActionTrace): Promise<{ ok: true; review: number }> {
	const task = (await tasksOf(trace.env, trace.access, gh, repo)).find((t) => t.issue === issue);
	if (!task) throw new ApiError(404, `#${issue} has no factory task.`);
	trace.scope.ids = { ...trace.scope.ids, ...taskIds(task) };
	if (task.status === "failed" && task.error === "Stopped from the console")
		throw new ApiError(409, `#${issue} was stopped.`);
	const panel = await loadPullRequest(gh, repo, task); // fresh, never the cache
	if (!panel.pr) throw new ApiError(404, `#${issue} has no pull request.`);
	if (panel.pr.state === "merged" || panel.pr.state === "closed")
		throw new ApiError(409, `Pull request #${panel.pr.number} is ${panel.pr.state}.`);
	if (panel.pr.fork) throw new ApiError(409, "Reviews on fork pull requests are ignored.");
	if (!panel.review) throw new ApiError(409, `Pull request #${panel.pr.number} has no review to send.`);
	await consoleDispatch(gh, repo, issue, "github-review", {
		issue,
		pr: panel.pr.number,
		review: panel.review.id,
		reviewer: panel.review.reviewer,
		state: panel.review.state,
		repo,
	}, trace);
	cache.delete(`${repo}:tasks`);
	return { ok: true, review: panel.review.id };
}

// ---------- routes ----------

const json = (data: unknown, status = 200) =>
	new Response(JSON.stringify(data), {
		status,
		headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
	});

const ALL_TIMEOUT_MS = 10_000;
const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error("Timed out.")), ms);
	});
	return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

/**
 * The tasks `user` is waiting on or running, across their visible repositories: waiting, running
 * or failed, and requested by them. A task whose requester isn't a known GitHub login is included.
 * One repository failing leaves the rest, with `errors: [{ repo, message }]`.
 */
async function tasksForAll(
	env: Env,
	access: UserAccess,
	fetchImpl: FetchFn,
	auth: AuthFn,
	ctx: ExecutionContext | undefined,
	timeoutMs = ALL_TIMEOUT_MS,
): Promise<{ tasks: (TaskView & { repo: string })[]; errors: { repo: string; message: string }[] }> {
	const tasks: (TaskView & { repo: string })[] = [];
	const errors: { repo: string; message: string }[] = [];
	await Promise.all(
		access.repos.map(async (repo) => {
			try {
				const gh = await repoClient(env, access, repo, auth, fetchImpl, ctx);
				for (const t of await withTimeout(tasksOf(env, access, gh, repo), timeoutMs)) {
					if (!["waiting", "running", "failed"].includes(t.status)) continue;
					const known = ON_GITHUB.has(t.origin.integration) ? t.requester : null;
					if (known && known.toLowerCase() !== access.login.toLowerCase()) continue;
					tasks.push({ ...t, repo });
				}
			} catch (e) {
				errors.push({ repo, message: e instanceof ApiError ? e.message : "Couldn't load this repository." });
			}
		}),
	);
	tasks.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
	errors.sort((a, b) => a.repo.localeCompare(b.repo));
	return { tasks, errors };
}

/** Runs a console action and writes its `console.action` row, with how it ended. */
async function logged<T>(trace: ActionTrace, action: string, run: () => Promise<T>): Promise<T> {
	const where = () => `${trace.scope.ids?.repo}${trace.scope.ids?.issue ? ` #${trace.scope.ids.issue}` : ""}`;
	try {
		const out = await run();
		logIn(trace.env, trace.scope, { kind: "console.action", level: "info", outcome: "ok", message: `Console ${action} on ${where()}`, data: { action } });
		return out;
	} catch (e) {
		// A refusal (4xx) is the console's own answer, from a template; anything else failed.
		const status = e instanceof StatusError ? e.status : e instanceof BodyError ? 400 : 500;
		const refused = status < 500;
		logIn(trace.env, trace.scope, {
			kind: "console.action", level: refused ? "info" : "error", outcome: refused ? "blocked" : "failed",
			message: refused ? `Console ${action} on ${where()} was refused` : `Console ${action} on ${where()} failed`,
			data: { action, status, ...(e instanceof StatusError && refused ? { reason: e.message.slice(0, 200) } : {}) },
		});
		throw e;
	}
}

async function tokenOrError(env: Env, access: Access, repo: string, auth: AuthFn, ctx?: ExecutionContext): Promise<string> {
	try {
		return await tokenFor(env, access, repo, auth);
	} catch (e) {
		if (e instanceof ApiError) throw e;
		log(env, ctx, { level: "error", source: "console", kind: "error", outcome: "failed", repo, message: `No GitHub App token for ${repo}`, data: errorData("installation token", e) });
		throw new ApiError(502, `No GitHub access to ${repo}. Is the GitHub App installed on it?`);
	}
}

export async function handleApi(
	request: Request,
	env: Env,
	fetchImpl: FetchFn = fetch,
	auth: AuthFn = githubAuth,
	ctx?: ExecutionContext,
): Promise<Response> {
	try {
		const session = readConsoleSession(env, request);
		if (!session) throw new ApiError(401, "Sign in with GitHub.");
		const { pathname, searchParams } = new URL(request.url);
		const parts = pathname.split("/").filter(Boolean).slice(1); // drop "api"
		const login = session.login;
		const get = request.method === "GET";

		// The one access for this request: every route below reads and writes only what it sees.
		const access = await userAccess(env, session, fetchImpl, Date.now(), ctx);
		if (get && parts[0] === "me" && parts.length === 1) return json({ user: login });
		if (get && parts[0] === "repos" && parts.length === 1) return json({ repos: access.repos });
		if (get && parts[0] === "tasks" && parts.length === 1 && searchParams.get("scope") === "all")
			return json(await tasksForAll(env, access, fetchImpl, auth, ctx));
		// The activity log (activity-api.ts), limited to the rows this session sees.
		const activity = get ? await activityApi(env, access, parts, searchParams) : null;
		if (activity) return activity;

		if (get && parts[0] === "integrations" && parts.length === 1) return await listIntegrations(env, access, ctx);
		if (parts[0] === "projects" || (parts[0] === "repos" && parts[3] === "connections" && parts.length === 4))
			// A wrapper, not fetchImpl itself: projects.ts calls deps.fetch(…), and Workers' fetch called
			// as a method of another object throws "Illegal invocation".
			return await handleProjects(request, env, session, access, parts, { fetch: (url, init) => fetchImpl(url, init), auth, jwt: appJwt, ctx });

		if (parts[0] !== "repos" || parts.length < 4) throw new ApiError(404, "Not found.");
		const want = `${parts[1]}/${parts[2]}`;
		const repo = access.repos.find((r) => r.toLowerCase() === want.toLowerCase());
		if (!repo) throw new ApiError(404, "Not found.");
		const rest = parts.slice(3);
		// A stage run's trace (traces.ts), from the relay's own storage: it needs no GitHub token.
		const trace = get ? await tracesApi(env, access, repo, rest) : null;
		if (trace) return trace;
		// Reviews, their findings and the measures (reviews-api.ts), also from the relay's own storage.
		const reviews = get ? await readReviews(env, access, repo, rest, searchParams) : null;
		if (reviews) return json(reviews);
		const readBody = () => request.json().catch(() => ({})); // no body, or one that isn't JSON, is an empty one; JSON of the wrong shape is a 400
		if (request.method === "POST" && rest[0] === "findings" && rest.length === 4 && rest[3] === "outcome") {
			sameOrigin(request);
			const scope: LogScope = { ctx, source: "console", ids: { repo } };
			const set = async () => setOutcome(env, access, scope, repo, rest[1] ?? "", rest[2] ?? "", parseBody(OutcomeBody, await readBody(), "request body"));
			await logged({ env, access, scope }, "set outcome", set);
			return json({ ok: true });
		}
		if (rest[0] === "uploads") {
			if (!get) sameOrigin(request);
			const upload = await uploadsApi(request, env, access, repo, rest);
			if (upload) return upload;
			throw new ApiError(404, "Not found.");
		}
		const gh = await repoClient(env, access, repo, auth, fetchImpl, ctx);

		if (get) {
			if (rest[0] === "tasks" && rest.length === 1) return json({ tasks: await tasksOf(env, access, gh, repo) });
			if (rest[0] === "tasks" && rest.length === 3 && rest[2] === "pr") {
				const t = (await tasksOf(env, access, gh, repo)).find((t) => String(t.issue) === rest[1]);
				if (!t) throw new ApiError(404, "No such task.");
				return json(await prOf(gh, repo, t));
			}
			if (rest[0] === "tasks" && rest.length === 2) {
				const t = (await tasksOf(env, access, gh, repo)).find((t) => String(t.issue) === rest[1]);
				if (!t) throw new ApiError(404, "No such task.");
				// Only the detail reads the task's steps and traces from D1; the list stays GitHub-only.
				const [steps, delivery] = await Promise.all([
					stepsFor(access, env.DB, repo, t.issue),
					cached(`${repo}:delivery:${t.issue}`, TASK_TTL_MS, async () => stepTaskViews(env, access, gh, repo, t.issue, await tasksOf(env, access, gh, repo), savedStatus)).catch((e: unknown): StepTaskView[] => {
						// The rest of the task still shows without them.
						gh.report?.("the delivery steps", e);
						return [];
					}),
				]);
				const detail: TaskDetail = { ...t, delivery, ...(await withTraces(env, access, repo, t.issue, steps)) };
				return json(detail);
			}
			if (rest[0] === "runs" && rest.length === 1) return json({ runs: await listRunViews(env, access, gh, repo) });
			if (rest[0] === "blueprint" && rest.length === 1)
				return json(await cached(`${repo}:blueprint`, FILE_TTL_MS, () => loadBlueprint(gh, repo)));
			if (rest[0] === "automations" && rest.length === 1)
				return json({ automations: await cached(`${repo}:automations`, FILE_TTL_MS, () => loadAutomations(gh, repo)) });
		}

		const at = new URL(request.url).origin;
		if (request.method === "POST" && rest[0] === "tasks" && rest.length === 1) {
			sameOrigin(request);
			const trace: ActionTrace = { env, access, scope: { ctx, source: "console", ids: { repo } } };
			return json(await logged(trace, "new task", async () => startTask(gh, repo, access, parseBody(NewTaskBody, await readBody(), "request body"), at, trace)));
		}
		if (request.method === "POST" && rest[0] === "tasks" && rest.length === 5 && rest[2] === "steps" && rest[4] === "start") {
			sameOrigin(request);
			const [parent, step] = [Number(rest[1]), Number(rest[3])];
			if (!Number.isInteger(parent) || parent < 1 || !Number.isInteger(step) || step < 1) throw new ApiError(400, "Bad step.");
			const trace: ActionTrace = { env, access, scope: { ctx, source: "console", ids: { repo, issue: parent } } };
			return json(await logged(trace, "start step", () => startStep(gh, repo, parent, step, login, trace)));
		}
		const action = rest[2] ?? "";
		const kind = ACTIONS[action];
		if (request.method === "POST" && rest[0] === "tasks" && rest.length === 3 && (kind || action === "review")) {
			const issue = Number(rest[1]);
			if (!Number.isInteger(issue) || issue < 1) throw new ApiError(400, "Bad issue number.");
			const trace: ActionTrace = { env, access, scope: { ctx, source: "console", ids: { repo, issue } } };
			return json(
				await logged(trace, action, async () =>
					kind ? act(gh, repo, issue, action, kind, parseBody(ActionBody, await readBody(), "request body"), login, at, trace) : sendReview(gh, repo, issue, trace),
				),
			);
		}
		throw new ApiError(404, "Not found.");
	} catch (e) {
		if (e instanceof StatusError) return json({ error: e.message }, e.status);
		if (e instanceof BodyError) return json({ error: e.message }, 400);
		log(env, ctx, { level: "error", source: "console", kind: "error", outcome: "failed", message: "Unexpected error in the console API", data: errorData("api", e) });
		return json({ error: "Unexpected error in the console API." }, 500);
	}
}
