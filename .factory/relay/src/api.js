// Console API: read task state and runs from GitHub, and send the factory's
// console-* repository_dispatch events. The GitHub token stays in the Worker.
//
// Every request needs a console session (console-auth.js). Repositories live under
// `/api/repos/:owner/:repo/...`; each request first asks `visibleRepos`, and a repository the
// user can't see is a 404, for reads and actions alike. `/api/tasks?scope=all` fans out.
import { parse as parseYaml } from "../../runner/yaml.mjs";
import { githubAuth } from "./config.js";
import { readConsoleSession, visibleRepos } from "./console-auth.js";
import { readState, runEntries } from "../../runner/state.mjs";

const WORKFLOW_NAME = "factory";
const ACTIVE = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);
const RUN_NAME = /^factory #(\d+|-) (.+)$/;
const MAX_TEXT = 10_000;
const TASK_TTL_MS = 8_000;
const FILE_TTL_MS = 60_000;
const TOKEN_TTL_MS = 30 * 60_000; // installation tokens last an hour

export class ApiError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

// ---------- pure helpers (covered by api.test.js) ----------

/** `factory #9 linear-comment` → { issue: 9, event: "linear-comment" }. */
export function parseRunName(name) {
	const m = RUN_NAME.exec(name ?? "");
	return m ? { issue: m[1] === "-" ? null : Number(m[1]), event: m[2] } : null;
}

export function runStatus(run) {
	if (run.status !== "completed") return run.status === "in_progress" ? "running" : "queued";
	if (run.conclusion === "success") return "success";
	if (run.conclusion === "cancelled") return "cancelled";
	if (run.conclusion === "skipped") return "skipped";
	return "failed";
}

const runId = (url) => /\/runs\/(\d+)/.exec(url)?.[1] ?? null;

/** Done, running, failed or waiting; a task with no run and no wait died. */
export function deriveStatus(state, activeRun) {
	if (state.done) return { status: "done" };
	if (activeRun) return { status: "running" };
	if (state.stopped) return { status: "failed", error: "Stopped from the console" };
	if (state.failed) return { status: "failed", error: state.failed.error };
	if (state.waiting) return { status: "waiting" };
	return { status: "failed", error: "The run died before the stage finished." };
}

/** One segment per blueprint stage: done, waiting, running, failed or pending. */
export function stageProgress(stages, state, status) {
	const current = state.failed?.stage ?? state.waiting ?? state.next;
	let reached = true;
	return stages.map((name) => {
		if (state.done) return { stage: name, status: name in (state.outputs ?? {}) ? "done" : "pending" };
		if (name === current) {
			reached = false;
			return { stage: name, status: status === "failed" ? "failed" : status };
		}
		return { stage: name, status: reached ? "done" : "pending" };
	});
}

const field = (text, name) => new RegExp(`^${name}: (.+)$`, "m").exec(text ?? "")?.[1]?.trim();

export function taskView(issue, state, activeRun, stages = []) {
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
		source: state.linear ? "Linear" : "GitHub",
		requester: field(state.request, "author")?.replace(/^@/, "") ?? null,
		linearUrl: /^URL: (https:\/\/linear\.app\/\S+)/m.exec(state.request ?? "")?.[1] ?? null,
		thread: state.thread ?? [],
		question: status === "waiting" ? (lastWait?.text ?? null) : null,
		outputs: state.outputs ?? {},
		runs: runEntries(state),
		costUsd: state.cost_usd ?? 0,
		progress: stageProgress(stages, state, status),
	};
}

export function parseAutomation(id, text) {
	const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
	const meta = m ? (parseYaml(m[1]) ?? {}) : {};
	const trigger = meta.triggers?.[0] ?? {};
	return {
		id,
		name: meta.displayName ?? id,
		provider: trigger.provider ?? null,
		event: trigger.event ?? null,
		enabled: meta.enabled !== false,
		description: (m ? m[2] : text).trim().split("\n")[0] ?? "",
	};
}

// ---------- GitHub I/O ----------

function client(token, fetchImpl) {
	const call = async (path, { method = "GET", body, accept } = {}) => {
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
			let msg = detail;
			try {
				msg = JSON.parse(detail).message ?? detail;
			} catch {}
			throw new ApiError(502, `GitHub ${r.status}: ${String(msg).slice(0, 200)}`);
		}
		return r;
	};
	return {
		json: async (path, opts) => (await call(path, opts)).json(),
		text: async (path) => (await call(path, { accept: "application/vnd.github.raw+json" })).text(),
		send: (path, opts) => call(path, opts),
	};
}

const cache = new Map();
async function cached(key, ttl, load, now = Date.now()) {
	const hit = cache.get(key);
	if (hit && now - hit.at < ttl) return hit.value;
	const value = await load();
	cache.set(key, { at: now, value });
	return value;
}
export const clearCache = () => {
	cache.clear();
	tokens.clear();
};

const tokens = new Map();
/** A token for `repo`, reused for a while so the console doesn't mint one per request. */
async function tokenFor(env, repo, auth) {
	const hit = tokens.get(repo);
	if (hit && Date.now() - hit.at < TOKEN_TTL_MS) return hit.token;
	const { token } = await auth(env, repo);
	if (!token) throw new ApiError(500, "No GitHub credentials for the Worker (the GitHub App).");
	tokens.set(repo, { at: Date.now(), token });
	return token;
}

const TASKS_QUERY = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){
issues(first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title url updatedAt
comments(first:30){nodes{databaseId body}}}}}}`;

/**
 * The factory's runs, found by workflow name rather than file: a called workflow has no runs of
 * its own, so they belong to the caller (`factory.yml` in other repositories, `factory-self.yml`
 * in Feanor's), and both are named `factory`. A caller's `run-name` replaces the name on each run.
 */
async function listRuns(gh, repo) {
	const d = await gh.json(`/repos/${repo}/actions/runs?per_page=100`);
	return (d.workflow_runs ?? []).filter((r) => r.name === WORKFLOW_NAME || parseRunName(r.name));
}

/** Cancels the factory's active runs for `issue` in `repo`, except console-stop runs; returns how many. */
export async function cancelRuns(gh, repo, issue) {
	let cancelled = 0;
	for (const run of await listRuns(gh, repo)) {
		const n = parseRunName(run.name);
		if (ACTIVE.has(run.status) && n?.issue === issue && n.event !== "console-stop") {
			await gh.send(`/repos/${repo}/actions/runs/${run.id}/cancel`, { method: "POST" });
			cancelled++;
		}
	}
	return cancelled;
}

/** Cancels runs with a bare token, for the hosted relay. */
export const cancelRunsWith = (token, repo, issue, fetchImpl = fetch) =>
	cancelRuns(client(token, fetchImpl), repo, issue);

async function loadBlueprint(gh, repo) {
	const file = (p) => gh.text(`/repos/${repo}/contents/.factory/${p}`);
	const factory = parseYaml(await file("factory.yaml"));
	const bp = factory.blueprint ?? {};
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
			instructions: s.prompt?.file
				? await file(s.prompt.file).catch(() => "")
				: (s.prompt ?? ""),
		})),
	);
	const dir = await gh.json(`/repos/${repo}/contents/.factory/workers`);
	const workers = await Promise.all(
		dir.filter((d) => d.type === "dir").map(async (d) => {
			const text = await file(`workers/${d.name}/worker.md`).catch(() => "");
			const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
			const meta = m ? (parseYaml(m[1]) ?? {}) : {};
			return {
				name: d.name,
				model: meta.model ?? factory.agentDefaults?.model ?? null,
				description: meta.description ?? "",
				instructions: (m ? m[2] : text).trim(),
			};
		}),
	);
	return { name: factory.name, start: bp.start?.to, defaultWorker: bp.worker, stages, workers };
}

async function loadAutomations(gh, repo) {
	const dir = await gh.json(`/repos/${repo}/contents/.factory/automations`);
	return Promise.all(
		dir.filter((d) => d.type === "dir").map(async (d) =>
			parseAutomation(
				d.name,
				await gh.text(`/repos/${repo}/contents/.factory/automations/${d.name}/automation.md`),
			),
		),
	);
}

async function loadTasks(gh, repo) {
	const [owner, name] = repo.split("/");
	const [data, runs, blueprint] = await Promise.all([
		gh.json("/graphql", { method: "POST", body: { query: TASKS_QUERY, variables: { owner, name } } }),
		listRuns(gh, repo),
		cached(`${repo}:blueprint`, FILE_TTL_MS, () => loadBlueprint(gh, repo)),
	]);
	if (data.errors) throw new ApiError(502, `GitHub: ${data.errors[0]?.message ?? "GraphQL error"}`);
	const active = new Set(
		runs
			.filter((r) => ACTIVE.has(r.status))
			.map((r) => parseRunName(r.name))
			.filter((n) => n?.issue && n.event !== "console-stop")
			.map((n) => n.issue),
	);
	const stages = blueprint.stages.map((s) => s.name);
	const tasks = [];
	for (const issue of data.data?.repository?.issues?.nodes ?? []) {
		const saved = readState(
			issue.comments.nodes.map((c) => ({ id: c.databaseId, body: c.body })),
		);
		if (saved) tasks.push(taskView(issue, saved.state, active.has(issue.number), stages));
	}
	return tasks;
}

const tasksOf = (gh, repo) => cached(`${repo}:tasks`, TASK_TTL_MS, () => loadTasks(gh, repo));

async function listRunViews(gh, repo) {
	const [runs, tasks] = await Promise.all([listRuns(gh, repo), tasksOf(gh, repo)]);
	const stages = new Map();
	for (const t of tasks)
		for (const r of t.runs) {
			const id = runId(r.url);
			if (id && r.stage) stages.set(id, [...(stages.get(id) ?? []), r.stage]);
		}
	return runs.map((r) => {
		const n = parseRunName(r.name);
		const start = Date.parse(r.run_started_at ?? r.created_at);
		const end = r.status === "completed" ? Date.parse(r.updated_at) : Date.now();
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

const ACTIONS = {
	reply: "console-reply",
	approve: "console-approve",
	retry: "console-retry",
	stop: "console-stop",
};

async function act(gh, repo, issue, action, body, actor) {
	const task = (await tasksOf(gh, repo)).find((t) => t.issue === issue);
	if (!task) throw new ApiError(404, `#${issue} has no factory task.`);
	const text = typeof body?.text === "string" ? body.text.trim() : "";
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

	await gh.send(`/repos/${repo}/dispatches`, {
		method: "POST",
		body: {
			event_type: ACTIONS[action],
			client_payload: { issue, actor, ...(action === "reply" ? { text } : {}) },
		},
	});
	// Halt spend now; the console-stop run marks the state so nothing restarts.
	const cancelled = action === "stop" ? await cancelRuns(gh, repo, issue) : 0;
	cache.delete(`${repo}:tasks`);
	return { ok: true, cancelled };
}

// ---------- pull request panel ----------

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const PR_TTL_MS = 8_000;
const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/;
const THREADS_QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){
pullRequest(number:$n){reviewThreads(first:50){nodes{isResolved comments(first:20){nodes{
author{login} body path line originalLine url createdAt pullRequestReview{databaseId}}}}}}}}`;

/** The pull request a task produced, as `{ n, url }`, if it is in `repo`. Implement's PR wins over the spec's. */
export function taskPullRequest(task, repo) {
	const outs = task.outputs ?? {};
	const urls = [outs.implement?.pr, ...Object.values(outs).map((o) => o?.pr), ...Object.values(outs).map((o) => o?.spec_pr)];
	for (const url of urls) {
		const m = typeof url === "string" ? PR_URL.exec(url) : null;
		if (m && m[1].toLowerCase() === repo.toLowerCase()) return { n: Number(m[2]), url };
	}
	return null;
}

/**
 * The review "Send review to factory" sends: a human with write access (not a
 * bot) whose review says something. Same rule as the webhook path (specs/pr-review-resume.md).
 */
export function trustedReview(review, hasLineComments = false) {
	if (!review || review.user?.type === "Bot" || !TRUSTED.has(review.author_association)) return false;
	const state = String(review.state ?? "").toLowerCase();
	if (state === "commented" || state === "changes_requested") return true;
	return state === "approved" && (Boolean(review.body?.trim()) || hasLineComments);
}

const checkState = (c) => {
	if (c.status !== "completed") return "pending";
	if (c.conclusion === "action_required") return "held";
	return ["success", "neutral", "skipped"].includes(c.conclusion) ? "passed" : "failed";
};

const clip = (text, n = 240) => (text.length > n ? `${text.slice(0, n)}…` : text);

/** Trimmed pull request state for the panel. `{ pr: null }` when the task has none. */
export async function loadPullRequest(gh, repo, task) {
	const found = taskPullRequest(task, repo);
	if (!found) return { pr: null };
	const [owner, name] = repo.split("/");
	const pr = await gh.json(`/repos/${repo}/pulls/${found.n}`);
	const sha = pr.head?.sha;
	const [checks, runs, reviews, threads] = await Promise.all([
		gh.json(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`),
		// A workflow run waiting for approval may have no check run yet.
		gh.json(`/repos/${repo}/actions/runs?head_sha=${sha}&per_page=50`),
		gh.json(`/repos/${repo}/pulls/${found.n}/reviews?per_page=100`),
		gh.json("/graphql", { method: "POST", body: { query: THREADS_QUERY, variables: { owner, name, n: found.n } } }),
	]);
	if (threads.errors) throw new ApiError(502, `GitHub: ${threads.errors[0]?.message ?? "GraphQL error"}`);

	const checkRows = (checks.check_runs ?? []).map((c) => ({
		name: c.name,
		state: checkState(c),
		url: c.html_url ?? c.details_url ?? null,
	}));
	for (const r of runs.workflow_runs ?? [])
		if (r.conclusion === "action_required")
			checkRows.push({ name: r.name ?? "Workflow", state: "held", url: r.html_url });

	const nodes = threads.data?.repository?.pullRequest?.reviewThreads?.nodes ?? [];
	const open = nodes.filter((t) => !t.isResolved);
	const latest = open
		.map((t) => t.comments.nodes.at(-1))
		.filter(Boolean)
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
		nodes.flatMap((t) => t.comments.nodes.map((c) => c.pullRequestReview?.databaseId)).filter(Boolean),
	);
	const review = reviews
		.filter((r) => trustedReview(r, withLines.has(r.id)))
		.sort((a, b) => Date.parse(b.submitted_at) - Date.parse(a.submitted_at))[0];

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
					reviewer: review.user.login,
					state: review.state.toLowerCase(),
					submittedAt: review.submitted_at,
					url: review.html_url,
				}
			: null,
	};
}

const prOf = (gh, repo, task) =>
	cached(`${repo}:pr:${task.issue}`, PR_TTL_MS, () => loadPullRequest(gh, repo, task));

/** Sends the PR's latest trusted review to the factory, as the webhook path would (`github-review`). */
async function sendReview(gh, repo, issue) {
	const task = (await tasksOf(gh, repo)).find((t) => t.issue === issue);
	if (!task) throw new ApiError(404, `#${issue} has no factory task.`);
	if (task.status === "failed" && task.error === "Stopped from the console")
		throw new ApiError(409, `#${issue} was stopped.`);
	const panel = await loadPullRequest(gh, repo, task); // fresh, never the cache
	if (!panel.pr) throw new ApiError(404, `#${issue} has no pull request.`);
	if (panel.pr.state === "merged" || panel.pr.state === "closed")
		throw new ApiError(409, `Pull request #${panel.pr.number} is ${panel.pr.state}.`);
	if (panel.pr.fork) throw new ApiError(409, "Reviews on fork pull requests are ignored.");
	if (!panel.review) throw new ApiError(409, `Pull request #${panel.pr.number} has no review to send.`);
	await gh.send(`/repos/${repo}/dispatches`, {
		method: "POST",
		body: {
			event_type: "github-review",
			client_payload: {
				issue,
				pr: panel.pr.number,
				review: panel.review.id,
				reviewer: panel.review.reviewer,
				state: panel.review.state,
				repo,
			},
		},
	});
	cache.delete(`${repo}:tasks`);
	return { ok: true, review: panel.review.id };
}

// ---------- routes ----------

const json = (data, status = 200) =>
	new Response(JSON.stringify(data), {
		status,
		headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
	});

const ALL_TIMEOUT_MS = 10_000;
const withTimeout = (promise, ms) => {
	let timer;
	const late = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error("Timed out.")), ms);
	});
	return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

/**
 * The tasks `user` is waiting on or running, across their visible repositories: waiting, running
 * or failed, and requested by them. A task whose requester isn't a known GitHub login is included.
 * One repository failing leaves the rest, with `errors: [{ repo, message }]`.
 */
async function tasksForAll(env, repos, login, fetchImpl, auth, timeoutMs = ALL_TIMEOUT_MS) {
	const tasks = [];
	const errors = [];
	await Promise.all(
		repos.map(async (repo) => {
			try {
				const gh = client(await tokenOrError(env, repo, auth), fetchImpl);
				for (const t of await withTimeout(tasksOf(gh, repo), timeoutMs)) {
					if (!["waiting", "running", "failed"].includes(t.status)) continue;
					const known = t.source === "GitHub" && t.requester;
					if (known && t.requester.toLowerCase() !== login.toLowerCase()) continue;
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

async function tokenOrError(env, repo, auth) {
	try {
		return await tokenFor(env, repo, auth);
	} catch (e) {
		if (e instanceof ApiError) throw e;
		console.log(`api auth error: ${e.message}`);
		throw new ApiError(502, `No GitHub access to ${repo}. Is the GitHub App installed on it?`);
	}
}

export async function handleApi(request, env, fetchImpl = fetch, auth = githubAuth) {
	try {
		const session = readConsoleSession(env, request);
		if (!session) throw new ApiError(401, "Sign in with GitHub.");
		const { pathname, searchParams } = new URL(request.url);
		const parts = pathname.split("/").filter(Boolean).slice(1); // drop "api"
		const login = session.login;
		const get = request.method === "GET";

		if (get && parts[0] === "me" && parts.length === 1) return json({ user: login });
		const repos = async () => visibleRepos(env, session, fetchImpl);
		if (get && parts[0] === "repos" && parts.length === 1) return json({ repos: await repos() });
		if (get && parts[0] === "tasks" && parts.length === 1 && searchParams.get("scope") === "all")
			return json(await tasksForAll(env, await repos(), login, fetchImpl, auth));

		if (parts[0] !== "repos" || parts.length < 4) throw new ApiError(404, "Not found.");
		const want = `${parts[1]}/${parts[2]}`.toLowerCase();
		const repo = (await repos()).find((r) => r.toLowerCase() === want);
		if (!repo) throw new ApiError(404, "Not found.");
		const gh = client(await tokenOrError(env, repo, auth), fetchImpl);
		const rest = parts.slice(3);

		if (get) {
			if (rest[0] === "tasks" && rest.length === 1) return json({ tasks: await tasksOf(gh, repo) });
			if (rest[0] === "tasks" && rest.length === 3 && rest[2] === "pr") {
				const t = (await tasksOf(gh, repo)).find((t) => String(t.issue) === rest[1]);
				if (!t) throw new ApiError(404, "No such task.");
				return json(await prOf(gh, repo, t));
			}
			if (rest[0] === "tasks" && rest.length === 2) {
				const t = (await tasksOf(gh, repo)).find((t) => String(t.issue) === rest[1]);
				if (!t) throw new ApiError(404, "No such task.");
				return json(t);
			}
			if (rest[0] === "runs" && rest.length === 1) return json({ runs: await listRunViews(gh, repo) });
			if (rest[0] === "blueprint" && rest.length === 1)
				return json(await cached(`${repo}:blueprint`, FILE_TTL_MS, () => loadBlueprint(gh, repo)));
			if (rest[0] === "automations" && rest.length === 1)
				return json({ automations: await cached(`${repo}:automations`, FILE_TTL_MS, () => loadAutomations(gh, repo)) });
		}

		if (request.method === "POST" && rest[0] === "tasks" && rest.length === 3 && (ACTIONS[rest[2]] || rest[2] === "review")) {
			const issue = Number(rest[1]);
			if (!Number.isInteger(issue) || issue < 1) throw new ApiError(400, "Bad issue number.");
			if (rest[2] === "review") return json(await sendReview(gh, repo, issue));
			let body = {};
			try {
				body = await request.json();
			} catch {}
			return json(await act(gh, repo, issue, rest[2], body, login));
		}
		throw new ApiError(404, "Not found.");
	} catch (e) {
		if (e instanceof ApiError) return json({ error: e.message }, e.status);
		console.log(`api error: ${e.message}`);
		return json({ error: "Unexpected error in the console API." }, 500);
	}
}
