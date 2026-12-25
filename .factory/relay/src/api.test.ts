import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { consoleCookie, consoleCookieWithOrg, readConsoleSession } from "./console-session.ts";
import { clearVisibleCache, visibleRepos } from "./data/user-access.ts";
import type { TaskState } from "../../runner/schemas/state.ts";
import { writeState } from "../../runner/state.ts";
import {
	clearCache,
	deriveStatus,
	handleApi,
	parseAutomation,
	parseRunName,
	runStatus,
	stageProgress,
	taskPullRequest,
	trustedReview,
} from "./api.ts";
import type { Review } from "./schemas/github.ts";
import { d1, header, reply, sentJson, testEnv } from "./testing.ts";
import type { AutomationView, BlueprintView, PullRequestPanel, RunView, TaskDetail, TaskView } from "./types/api.ts";
import type { AuthFn } from "./types/config.ts";
import type { Env } from "./types/env.ts";
import type { FetchFn } from "./types/fetch.ts";

/** A request the fake GitHub saw; `body` is what the API sent as JSON. */
interface Call {
	path: string;
	method: string;
	body: { event_type?: string; client_payload?: unknown; query?: string } | undefined;
}
interface FakeGitHub {
	fetchImpl: FetchFn;
	calls: Call[];
}
interface FakeOptions {
	runs?: Record<string, unknown>[];
	states?: Record<number, TaskState>;
	/** Extra files under `.factory/`, by path. */
	files?: Record<string, string>;
}

beforeEach(() => {
	clearCache();
	clearVisibleCache();
});

test("parseRunName reads the issue and event", () => {
	assert.deepEqual(parseRunName("factory #9 linear-comment"), { issue: 9, event: "linear-comment" });
	assert.deepEqual(parseRunName("factory #- schedule"), { issue: null, event: "schedule" });
	assert.equal(parseRunName("Some other run"), null);
	assert.equal(parseRunName(undefined), null);
});

test("runStatus maps Actions statuses", () => {
	assert.equal(runStatus({ status: "in_progress" }), "running");
	assert.equal(runStatus({ status: "queued" }), "queued");
	assert.equal(runStatus({ status: "completed", conclusion: "success" }), "success");
	assert.equal(runStatus({ status: "completed", conclusion: "timed_out" }), "failed");
	assert.equal(runStatus({ status: "completed", conclusion: "cancelled" }), "cancelled");
});

test("deriveStatus: done, running, stopped, failed, waiting, died", () => {
	assert.equal(deriveStatus({ done: true }, true).status, "done");
	assert.equal(deriveStatus({ waiting: "spec" }, true).status, "running");
	assert.deepEqual(deriveStatus({ stopped: true, waiting: "spec" }, false), {
		status: "failed",
		error: "Stopped from the console",
	});
	assert.deepEqual(deriveStatus({ failed: { stage: "implement", error: "boom" }, waiting: "implement" }, false), {
		status: "failed",
		error: "boom",
	});
	assert.equal(deriveStatus({ waiting: "spec" }, false).status, "waiting");
	const died = deriveStatus({ next: "implement" }, false);
	assert.equal(died.status, "failed");
	assert.match(String(died.error), /died/);
});

test("stageProgress marks stages before, at and after the current one", () => {
	const stages = ["triage", "spec", "implement", "handoff"];
	const p = stageProgress(stages, { waiting: "spec" }, "waiting").map((s) => s.status);
	assert.deepEqual(p, ["done", "waiting", "pending", "pending"]);
	const f = stageProgress(stages, { failed: { stage: "implement", error: "e" }, waiting: "implement" }, "failed").map((s) => s.status);
	assert.deepEqual(f, ["done", "done", "failed", "pending"]);
	const d = stageProgress(stages, { done: true, outputs: { triage: {}, handoff: {} } }, "done").map((s) => s.status);
	assert.deepEqual(d, ["done", "pending", "pending", "done"]);
});

test("parseAutomation reads enabled, provider and event", () => {
	const a = parseAutomation("x", "---\ndisplayName: Hi\nenabled: false\ntriggers:\n  - provider: github\n    event: issue_labeled\n---\nDo the thing.\nMore.");
	assert.deepEqual(a, { id: "x", name: "Hi", provider: "github", event: "issue_labeled", enabled: false, description: "Do the thing." });
	assert.equal(parseAutomation("y", "---\ntriggers: []\n---\nb").enabled, true);
});

// A fake GitHub: issues with state comments, workflow runs, and a record of writes.
function fakeGitHub({ runs = [], states = {}, files = {} }: FakeOptions = {}): FakeGitHub {
	const calls: Call[] = [];
	const issues = Object.entries(states).map(([n, state]) => ({
		number: Number(n),
		title: `Task ${n}`,
		url: `https://github.com/o/r/issues/${n}`,
		updatedAt: "2026-11-28T10:00:00Z",
		comments: { nodes: [{ databaseId: 1, body: writeState(state) }] },
	}));
	const fetchImpl: FetchFn = async (url, init = {}) => {
		const path = url.replace("https://api.github.com", "");
		calls.push({ path, method: init.method ?? "GET", body: sentJson<Call["body"]>(init) });
		if (/^\/repos\/[^/]+\/[^/]+$/.test(path)) return reply({ permissions: { pull: true, push: true } });
		if (path === "/graphql") return reply({ data: { repository: { issues: { nodes: issues } } } });
		if (/^\/repos\/[^/]+\/[^/]+\/actions\/runs\?per_page/.test(path)) return reply({ workflow_runs: runs });
		const file = Object.entries(files).find(([p]) => path.endsWith(`/contents/.factory/${p}`));
		if (file) return reply(file[1]);
		if (path.endsWith("/factory.yaml"))
			return reply("name: F\nblueprint:\n  worker: foreman\n  stages:\n    triage: { worker: builder, to: spec }\n    spec: { worker: builder, to: end, prompt: hello }\n");
		if (path.endsWith("/contents/.factory/workers")) return reply([{ type: "dir", name: "builder" }]);
		if (path.endsWith("/worker.md")) return reply("---\nmodel: sonnet\n---\nBuild.");
		if (path.endsWith("/contents/.factory/automations")) return reply([{ type: "dir", name: "a" }]);
		if (path.endsWith("/automation.md")) return reply("---\nenabled: false\ntriggers:\n  - provider: github\n    event: e\n---\nDesc");
		if (path.endsWith("/dispatches") || path.endsWith("/cancel")) return reply("", true, 204);
		return reply({ message: "Bad credentials" }, false, 401);
	};
	return { fetchImpl, calls };
}

const devAuth: AuthFn = async (_env, _access, repo) => ({ repo, token: "tok-secret" });
/** A D1 with the App installed on `repos`. */
const fakeDb = (repos: string[]) => {
	const db = d1();
	for (const repo of repos) db.raw.prepare("INSERT INTO installations VALUES (1, ?)").run(repo);
	return db;
};
/** A GitHub task's `factory-event` payload from the console: the task's own origin, typed in the console. */
const fromConsole = (issue: number, kind: string, actor: string, text = "", origin: object = {}) => ({
	issue,
	kind,
	origin: { integration: "github", displayName: "GitHub", can: { converse: true, reread: false, steps: true }, issue, ref: String(issue), session: null, thread: null, ...origin },
	via: "console",
	author: actor,
	text,
	attachments: [],
	item: null,
});
const KEY = "test-key";
const cookieFor = async (login: string, id = 1, token = "user-token") =>
	(await consoleCookie(testEnv({ TOKEN_ENCRYPTION_KEY: KEY }), { login, id, token })).split(";")[0] ?? "";
const cookie = await cookieFor("james");
const env: Env = testEnv({ TOKEN_ENCRYPTION_KEY: KEY, DB: fakeDb(["o/r"]) });
const req = (path: string, method = "GET", body?: unknown, cookieValue: string = cookie) =>
	new Request(`https://console.example.com${path}`, {
		method,
		body: body === undefined ? undefined : JSON.stringify(body),
		headers: cookieValue ? { cookie: cookieValue } : {},
	});
const states = {
	9: { issue: 9, next: "spec", waiting: "spec", request: "author: James\nURL: https://linear.app/x/issue/JOP-1/t", thread: [{ from: "factory/spec", text: "Q?" }], outputs: {}, runs: ["https://github.com/o/r/actions/runs/55"], linear: "l" },
	8: { issue: 8, next: "spec", waiting: null, request: "r", thread: [], outputs: {}, runs: [] },
	7: { issue: 7, next: "end", done: true, request: "r", thread: [], outputs: {}, runs: [] },
} satisfies Record<number, TaskState>;
const run = (id: number, name: string, status = "in_progress") => ({ id, name, status, html_url: `https://github.com/o/r/actions/runs/${id}`, event: "repository_dispatch", created_at: "2026-11-28T10:00:00Z", run_started_at: "2026-11-28T10:00:00Z", updated_at: "2026-11-28T10:01:30Z", conclusion: status === "completed" ? "success" : null });

test("GET /api/tasks derives status from state and runs", async () => {
	const gh = fakeGitHub({ states, runs: [run(60, "factory #8 linear-comment")] });
	const r = await handleApi(req("/api/repos/o/r/tasks"), { ...env, LINEAR_CLIENT_ID: "c" }, gh.fetchImpl, devAuth);
	const { tasks } = await r.json<{ tasks: TaskView[] }>();
	const by = Object.fromEntries(tasks.map((t) => [t.issue, t]));
	assert.equal(by[9]?.status, "waiting");
	assert.equal(by[9]?.question, "Q?");
	assert.deepEqual(by[9]?.origin, { integration: "linear", name: "Linear", label: "JOP-1", url: "https://linear.app/x/issue/JOP-1/t" });
	assert.deepEqual(by[8]?.origin, { integration: "github", name: "GitHub", label: "o/r#8", url: "https://github.com/o/r/issues/8" });
	assert.equal(by[8]?.status, "running");
	assert.equal(by[7]?.status, "done");
	assert.equal(by[9]?.progress[1]?.status, "waiting");
});

test("GET /api/tasks/:issue returns the task's steps, oldest first, only for that repository and issue", async () => {
	const DB = d1();
	DB.raw.exec(`INSERT INTO workspaces (linear_org_id, app_token_enc) VALUES ('org', 'x');
		INSERT INTO links VALUES ('org', 'team', '', 'o/r');
		INSERT INTO installations VALUES (1, 'o/r');`);
	const step = (repo: string, issue: number, stage: string, at: string, cost: number) =>
		DB.raw
			.prepare(
				`INSERT INTO steps (repo, issue, linear, stage, run_url, preset, worker, model, effort, budget_usd, cost_usd, started_at, duration_ms, result, questions)
				VALUES (?, ?, 'l', ?, 'https://github.com/o/r/actions/runs/55', 'pipeline', 'builder', 'opus', NULL, NULL, ?, ?, 60000, 'wait', 1)`,
			)
			.run(repo, issue, stage, cost, at);
	step("o/r", 9, "spec", "2026-11-28T10:05:00.000Z", 2);
	step("o/r", 9, "triage", "2026-11-28T10:00:00.000Z", 0.5);
	step("o/r", 8, "triage", "2026-11-28T10:00:00.000Z", 9);
	step("o/other", 9, "triage", "2026-11-28T10:00:00.000Z", 9);
	const e: Env = { ...env, DB };
	const gh = fakeGitHub({ states });
	const r = await handleApi(req("/api/repos/O/R/tasks/9"), e, gh.fetchImpl, devAuth);
	assert.equal(r.status, 200);
	const detail = await r.json<TaskDetail>();
	assert.equal(detail.issue, 9);
	assert.deepEqual(detail.steps.map((s) => [s.stage, s.cost_usd, s.effort, s.questions]), [["triage", 0.5, null, 1], ["spec", 2, null, 1]]);
	// The list doesn't carry steps.
	const { tasks } = await (await handleApi(req("/api/repos/o/r/tasks"), e, gh.fetchImpl, devAuth)).json<{ tasks: TaskView[] }>();
	assert.ok(tasks.every((t) => !("steps" in t)));
	// A task with no traces has an empty list.
	const none = await (await handleApi(req("/api/repos/o/r/tasks/7"), e, gh.fetchImpl, devAuth)).json<TaskDetail>();
	assert.deepEqual(none.steps, []);
});

test("GET /api/runs joins stage from task state", async () => {
	const gh = fakeGitHub({ states, runs: [run(55, "factory #9 linear-issue", "completed"), run(56, "factory")] });
	const { runs } = await (await handleApi(req("/api/repos/o/r/runs"), env, gh.fetchImpl, devAuth)).json<{ runs: RunView[] }>();
	assert.equal(runs[0]?.issue, 9);
	assert.equal(runs[0]?.status, "success");
	assert.equal(runs[0]?.durationSec, 90);
	assert.equal(runs[1]?.issue, null);
	assert.equal(runs.length, 2);
});

test("GET /api/blueprint and /api/automations read .factory", async () => {
	const gh = fakeGitHub();
	const bp = await (await handleApi(req("/api/repos/o/r/blueprint"), env, gh.fetchImpl, devAuth)).json<BlueprintView>();
	assert.deepEqual(bp.stages.map((s) => s.name), ["triage", "spec"]);
	assert.equal(bp.stages[1]?.instructions, "hello");
	assert.equal(bp.workers[0]?.model, "sonnet");
	const { automations } = await (await handleApi(req("/api/repos/o/r/automations"), env, gh.fetchImpl, devAuth)).json<{ automations: AutomationView[] }>();
	assert.equal(automations[0]?.enabled, false);
});

test("GET /api/blueprint merges the blueprint over its preset when the repository has the preset file", async () => {
	const files = {
		"factory.yaml": "name: F\nblueprint:\n  preset: solo\n  stages:\n    solo: { model: haiku, to: extra }\n    extra: { worker: foreman }\n",
		"presets/solo.yaml": "worker: builder\nstart:\n  to: solo\nstages:\n  solo: { prompt: Do it., to: end }\n",
	};
	const bp = await (await handleApi(req("/api/repos/o/r/blueprint"), env, fakeGitHub({ files }).fetchImpl, devAuth)).json<BlueprintView>();
	assert.equal(bp.start, "solo");
	assert.equal(bp.defaultWorker, "builder");
	assert.deepEqual(bp.stages.map((s) => [s.name, s.worker, s.instructions, s.routes.map((r) => r.stage)]), [
		["solo", "builder", "Do it.", ["extra"]],
		["extra", "foreman", "", []],
	]);
});

// A repository added through the console: only `factory.yaml`, with Feanor's `.factory/` behind it.
function setupOnlyGitHub(): FakeGitHub {
	const base = fakeGitHub({ states });
	const feanor = "/repos/Jopgood/feanor/contents/.factory/";
	const theirs: Record<string, unknown> = {
		"factory.yaml": "name: Feanor\nagentDefaults:\n  model: opus\n",
		"presets/bare.yaml": "worker: bare\nstart:\n  to: bare\nstages:\n  bare: { prompt: Do the task., to: end }\n",
		workers: [{ type: "dir", name: "bare" }, { type: "dir", name: "builder" }],
		"workers/bare/worker.md": "---\ndescription: One agent.\n---\nDo it all.",
		"workers/builder/worker.md": "---\nmodel: sonnet\n---\nBuild.",
		automations: [{ type: "dir", name: "github-issues" }],
		"automations/github-issues/automation.md": "---\ntriggers:\n  - provider: github\n    event: issues\n---\nIssues become tasks.",
	};
	const fetchImpl: FetchFn = async (url, init) => {
		const path = url.replace("https://api.github.com", "");
		if (path.startsWith(feanor)) {
			base.calls.push({ path, method: init?.method ?? "GET", body: undefined });
			const [file, query] = path.slice(feanor.length).split("?");
			const hit = query === "ref=main" ? theirs[file ?? ""] : undefined;
			return hit === undefined ? reply({ message: "Not Found" }, false, 404) : reply(hit);
		}
		if (path === "/repos/o/r/contents/.factory/factory.yaml") return reply("name: Sandbox\nblueprint:\n  preset: bare\n  stages:\n    bare: { model: haiku }\n");
		if (path.startsWith("/repos/o/r/contents/.factory/")) return reply({ message: "Not Found" }, false, 404);
		return base.fetchImpl(url, init);
	};
	return { fetchImpl, calls: base.calls };
}

test("a repository with only factory.yaml reads its preset, workers and automations from Feanor's defaults", async () => {
	const gh = setupOnlyGitHub();
	const get = (p: string) => handleApi(req(`/api/repos/o/r/${p}`), env, gh.fetchImpl, devAuth);
	const bp = await (await get("blueprint")).json<BlueprintView>();
	assert.equal(bp.name, "Sandbox");
	assert.equal(bp.start, "bare");
	assert.deepEqual(bp.stages.map((s) => [s.name, s.worker, s.instructions]), [["bare", "bare", "Do the task."]]);
	// Feanor's factory.yaml is under the repository's, as the runner merges them.
	assert.deepEqual(bp.workers.map((w) => [w.name, w.model, w.instructions]), [["bare", "opus", "Do it all."], ["builder", "sonnet", "Build."]]);
	const { automations } = await (await get("automations")).json<{ automations: AutomationView[] }>();
	assert.deepEqual(automations.map((a) => [a.id, a.event, a.description]), [["github-issues", "issues", "Issues become tasks."]]);
	const { tasks } = await (await get("tasks")).json<{ tasks: TaskView[] }>();
	assert.deepEqual(tasks.map((t) => t.issue).sort(), Object.keys(states).map(Number).sort());
	assert.ok(tasks.every((t) => t.progress.map((p) => p.stage).join() === "bare"));
	assert.equal((await get("runs")).status, 200);
});

test("a repository's own .factory file wins over Feanor's", async () => {
	const files = { "workers/bare/worker.md": "---\nmodel: haiku\n---\nMine." };
	const base = setupOnlyGitHub();
	const fetchImpl: FetchFn = async (url, init) => {
		const own = Object.entries(files).find(([p]) => url.endsWith(`/repos/o/r/contents/.factory/${p}`));
		return own ? reply(own[1]) : base.fetchImpl(url, init);
	};
	const bp = await (await handleApi(req("/api/repos/o/r/blueprint"), env, fetchImpl, devAuth)).json<BlueprintView>();
	assert.deepEqual(bp.workers.find((w) => w.name === "bare")?.instructions, "Mine.");
});

test("tasks still list when the blueprint can't be read, without progress", async () => {
	const base = fakeGitHub({ states });
	const fetchImpl: FetchFn = async (url, init) =>
		url.includes("/contents/.factory/") ? reply({ message: "Server Error" }, false, 500) : base.fetchImpl(url, init);
	const r = await handleApi(req("/api/repos/o/r/tasks"), env, fetchImpl, devAuth);
	assert.equal(r.status, 200);
	const { tasks } = await r.json<{ tasks: TaskView[] }>();
	assert.ok(tasks.length > 0 && tasks.every((t) => t.progress.length === 0));
	assert.equal((await handleApi(req("/api/repos/o/r/blueprint"), env, fetchImpl, devAuth)).status, 502);
});

test("reply, approve and retry dispatch factory events with the actor, from the task's own origin", async () => {
	const DB = fakeDb(["o/r"]);
	DB.raw.exec("INSERT INTO task_origins (integration, external_ref, repo, issue, external_session) VALUES ('linear', 'lin-9', 'o/r', 9, 's9')");
	const env: Env = testEnv({ TOKEN_ENCRYPTION_KEY: KEY, LINEAR_CLIENT_ID: "c", DB });
	const inLinear = { integration: "linear", displayName: "Linear", can: { converse: true, reread: true, steps: true }, ref: "lin-9", session: "s9" };
	const gh = fakeGitHub({ states: { ...states, 6: { issue: 6, next: "x", waiting: "x", failed: { stage: "x", error: "e" }, thread: [], outputs: {}, runs: [] } } });
	const post = (p: string, b?: unknown) => handleApi(req(p, "POST", b), env, gh.fetchImpl, devAuth);
	assert.equal((await post("/api/repos/o/r/tasks/9/reply", { text: " hi " })).status, 200);
	assert.equal((await post("/api/repos/o/r/tasks/9/approve")).status, 200);
	assert.equal((await post("/api/repos/o/r/tasks/6/retry")).status, 200);
	const sent = gh.calls.filter((c) => c.path.endsWith("/dispatches")).map((c) => c.body);
	assert.deepEqual(sent, [
		{ event_type: "factory-event", client_payload: fromConsole(9, "replied", "james", "hi", inLinear) },
		{ event_type: "factory-event", client_payload: fromConsole(9, "approved", "james", "", inLinear) },
		{ event_type: "factory-event", client_payload: fromConsole(6, "retry", "james") },
	]);
	const rows = DB.raw.prepare("SELECT message, data FROM activity WHERE kind = 'dispatch.sent' ORDER BY id").all();
	assert.deepEqual({ ...rows[0] }, { message: "Dispatched factory-event (replied) to o/r #9", data: '{"event_type":"factory-event","event":"replied"}' });
});

test("actions are validated", async () => {
	const gh = fakeGitHub({ states });
	const post = (p: string, b?: unknown, e: Env = env) => handleApi(req(p, "POST", b), e, gh.fetchImpl, devAuth);
	assert.equal((await post("/api/repos/o/r/tasks/9/reply", { text: "  " })).status, 400);
	assert.equal((await post("/api/repos/o/r/tasks/99/reply", { text: "x" })).status, 404);
	assert.equal((await post("/api/repos/o/r/tasks/9/retry")).status, 409);
	assert.equal((await post("/api/repos/o/r/tasks/9/stop")).status, 409);
	assert.equal((await post("/api/repos/o/r/tasks/7/approve")).status, 409);
	assert.equal((await post("/api/repos/o/r/tasks/abc/reply", { text: "x" })).status, 400);
	assert.equal(gh.calls.filter((c) => c.path.endsWith("/dispatches")).length, 0);
});

test("stop dispatches a stop that names no issue for its run, and cancels the in-flight run", async () => {
	const gh = fakeGitHub({ states, runs: [run(60, "factory #8 linear-comment"), run(61, "factory #8 console-stop"), run(62, "factory #9 x"), run(64, "factory #- factory-event")] });
	const r = await handleApi(req("/api/repos/o/r/tasks/8/stop", "POST", {}), env, gh.fetchImpl, devAuth);
	assert.deepEqual(await r.json(), { ok: true, cancelled: 1 });
	assert.deepEqual(gh.calls.filter((c) => c.path.endsWith("/cancel")).map((c) => c.path), ["/repos/o/r/actions/runs/60/cancel"]);
	const { issue: _, ...stop } = fromConsole(8, "stop", "james");
	assert.deepEqual(gh.calls.find((c) => c.path.endsWith("/dispatches"))?.body, { event_type: "factory-event", client_payload: stop });
	// The stop's own run (64 here) isn't taken for the task's, so the task reads as over while it runs.
	const after = fakeGitHub({ states: { 8: { ...states[8], stopped: true } }, runs: [run(64, "factory #- factory-event")] });
	clearCache();
	const { tasks } = await (await handleApi(req("/api/repos/o/r/tasks"), env, after.fetchImpl, devAuth)).json<{ tasks: TaskView[] }>();
	assert.equal(tasks[0]?.status, "failed");
});

// Which workflow file calls the factory doesn't matter: runs are found by name.
for (const caller of ["factory.yml", "factory-self.yml"]) {
	const callerRuns = () => [
		{ ...run(60, "factory #8 linear-comment"), path: `.github/workflows/${caller}` },
		{ ...run(61, "factory #8 console-stop"), path: `.github/workflows/${caller}` },
		{ ...run(63, "ci"), path: ".github/workflows/ci.yml" },
	];

	test(`runs are listed when the caller is ${caller}`, async () => {
		const gh = fakeGitHub({ states, runs: callerRuns() });
		const { runs } = await (await handleApi(req("/api/repos/o/r/runs"), env, gh.fetchImpl, devAuth)).json<{ runs: RunView[] }>();
		assert.deepEqual(runs.map((r) => r.id), [60, 61]);
	});

	test(`stop cancels the in-flight run when the caller is ${caller}`, async () => {
		const gh = fakeGitHub({ states, runs: callerRuns() });
		const r = await handleApi(req("/api/repos/o/r/tasks/8/stop", "POST", {}), env, gh.fetchImpl, devAuth);
		assert.deepEqual(await r.json(), { ok: true, cancelled: 1 });
		assert.deepEqual(gh.calls.filter((c) => c.path.endsWith("/cancel")).map((c) => c.path), ["/repos/o/r/actions/runs/60/cancel"]);
	});
}

test("errors never leak the token", async () => {
	const bad = fakeGitHub();
	bad.fetchImpl = async (url) =>
		url.endsWith("/repos/o/r")
			? reply({ permissions: { pull: true, push: true } })
			: reply('{"message":"Bad credentials"}', false, 401);
	const r = await handleApi(req("/api/repos/o/r/tasks"), env, bad.fetchImpl, devAuth);
	const body = await r.text();
	assert.equal(r.status, 502);
	assert.match(body, /Bad credentials/);
	assert.ok(!body.includes("tok-secret"));
});

// ---------- console access ----------

// A GitHub where the signed-in user's token can read only `readable`; everything else is `fakeGitHub`.
function accessGitHub(readable: string[], opts?: FakeOptions, readOnly: string[] = []): FakeGitHub & { checks: string[] } {
	const base = fakeGitHub(opts);
	const checks: string[] = [];
	const fetchImpl: FetchFn = async (url, init) => {
		const repo = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)$/.exec(url)?.[1];
		if (repo && header(init, "Authorization") === "Bearer user-token") {
			checks.push(repo);
			if (readOnly.includes(repo)) return reply({ permissions: { pull: true, push: false } });
			return readable.includes(repo) ? reply({ permissions: { pull: true, push: true } }) : reply({}, false, 404);
		}
		return base.fetchImpl(url, init);
	};
	return { fetchImpl, calls: base.calls, checks };
}
const sessionOf = async (login: string, id: number) => {
	const raw = (await cookieFor(login, id)).split("=")[1];
	const s = readConsoleSession(env, new Request("https://x", { headers: { cookie: `feanor_console=${raw}` } }));
	assert.ok(s, "a valid session");
	return s;
};

test("visibleRepos: installed and writable is visible, with or without a Linear link; installed without access and not installed are hidden", async () => {
	const gh = accessGitHub(["o/r", "o/unlinked", "o/notinstalled"]);
	const DB = d1();
	DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r'), (1, 'o/secret'), (1, 'o/unlinked')");
	DB.raw.exec("INSERT INTO workspaces (linear_org_id, app_token_enc) VALUES ('org1', 'x')");
	DB.raw.exec("INSERT INTO links VALUES ('org1', 't1', '', 'o/r'), ('org1', 't2', '', 'o/notinstalled')");
	const e = { ...env, DB };
	assert.deepEqual(await visibleRepos(e, await sessionOf("james", 1), gh.fetchImpl), ["o/r", "o/unlinked"]);
	assert.deepEqual(gh.checks.sort(), ["o/r", "o/secret", "o/unlinked"]);
});

test("visibleRepos: a repository the user can only read (any public one) is hidden", async () => {
	const gh = accessGitHub([], undefined, ["o/r"]);
	const e = { ...env, DB: fakeDb(["o/r"]) };
	assert.deepEqual(await visibleRepos(e, await sessionOf("stranger", 99), gh.fetchImpl), []);
});

test("visibleRepos: cached for 60s per user, then access revoked takes effect", async () => {
	const readable = ["o/r"];
	const gh = accessGitHub(readable);
	const user = await sessionOf("james", 1);
	const t0 = 1_800_000_000_000;
	assert.deepEqual(await visibleRepos(env, user, gh.fetchImpl, t0), ["o/r"]);
	readable.length = 0; // revoked
	assert.deepEqual(await visibleRepos(env, user, gh.fetchImpl, t0 + 59_000), ["o/r"]);
	assert.equal(gh.checks.length, 1);
	assert.deepEqual(await visibleRepos(env, user, gh.fetchImpl, t0 + 60_000), []);
	// Another user has their own cache entry.
	readable.push("o/r");
	assert.deepEqual(await visibleRepos(env, await sessionOf("ada", 2), gh.fetchImpl, t0 + 60_000), ["o/r"]);
});

test("/api needs a console session: 401 without one, or with a forged or expired cookie", async () => {
	const gh = fakeGitHub({ states });
	for (const path of ["/api/me", "/api/repos", "/api/tasks?scope=all", "/api/repos/o/r/tasks"]) {
		assert.equal((await handleApi(req(path, "GET", undefined, ""), env, gh.fetchImpl, devAuth)).status, 401, path);
	}
	assert.equal((await handleApi(req("/api/repos/o/r/tasks/9/approve", "POST", undefined, ""), env, gh.fetchImpl, devAuth)).status, 401);
	const forged = `${cookie}x`;
	assert.equal((await handleApi(req("/api/me", "GET", undefined, forged), env, gh.fetchImpl, devAuth)).status, 401);
	const expired = (await consoleCookie(testEnv({ TOKEN_ENCRYPTION_KEY: KEY }), { login: "james", id: 1, token: "t" }, 1)).split(";")[0];
	assert.equal((await handleApi(req("/api/me", "GET", undefined, expired), env, gh.fetchImpl, devAuth)).status, 401);
	assert.equal(gh.calls.length, 0);
});

test("/api/repos is a 401 when GitHub rejects the user's token, not an empty list", async () => {
	const e = { ...env, DB: fakeDb(["o/r"]) };
	const expired: FetchFn = async () => reply({ message: "Bad credentials" }, false, 401);
	const c = await cookieFor("lapsed", 31);
	for (const path of ["/api/repos", "/api/tasks?scope=all", "/api/repos/o/r/tasks"]) {
		const r = await handleApi(req(path, "GET", undefined, c), e, expired, devAuth);
		assert.equal(r.status, 401, path);
	}
});

test("the console session ends when GitHub's token does, and after a week at most", async () => {
	const e = testEnv({ TOKEN_ENCRYPTION_KEY: KEY });
	const t0 = 1_800_000_000_000;
	const exp = async (expiresIn?: number) => {
		const c = (await consoleCookie(e, { login: "james", id: 1, token: "t", expiresIn }, t0)).split(";")[0] ?? "";
		return (readConsoleSession(e, new Request("https://x", { headers: { cookie: c } }), t0)?.exp ?? 0) - t0;
	};
	assert.equal(await exp(28_800), 28_800_000);
	assert.equal(await exp(), 7 * 24 * 3600 * 1000);
	assert.equal(await exp(60 * 24 * 3600), 7 * 24 * 3600 * 1000);
});

test("the console cookie holds the token encrypted", async () => {
	const c = await cookieFor("james", 1, "ghu_secret");
	assert.ok(!c.includes("ghu_secret"));
	assert.ok(!Buffer.from((c.split("=")[1] ?? "").split(".")[0] ?? "", "base64url").toString().includes("ghu_secret"));
});

test("/api/me names the login, and /api/repos lists only visible repositories", async () => {
	const gh = accessGitHub(["o/r"]);
	const e = { ...env, DB: fakeDb(["o/r", "o/secret"]) };
	assert.deepEqual(await (await handleApi(req("/api/me"), e, gh.fetchImpl, devAuth)).json(), { user: "james" });
	assert.deepEqual(await (await handleApi(req("/api/repos"), e, gh.fetchImpl, devAuth)).json(), { repos: ["o/r"] });
});

test("scoped routes are 404 for hidden, read-only and unlinked repositories, reads and actions, without minting a token", async () => {
	// o/public: linked, and readable by the user like any public repository, but not writable.
	const gh = accessGitHub(["o/r"], { states }, ["o/public"]);
	const e = { ...env, DB: fakeDb(["o/r", "o/secret", "o/public"]) };
	const auth = async () => assert.fail("no token for a hidden repository");
	for (const repo of ["o/secret", "o/unlinked", "O/SECRET", "o/public"]) {
		const routes: [string, string][] = [
			["GET", "tasks"], ["GET", "tasks/9"], ["GET", "tasks/9/pr"], ["GET", "runs"], ["GET", "blueprint"], ["GET", "automations"],
			["POST", "tasks/9/reply"], ["POST", "tasks/9/approve"], ["POST", "tasks/9/retry"], ["POST", "tasks/9/stop"], ["POST", "tasks/9/review"],
		];
		for (const [method, path] of routes) {
			const r = await handleApi(req(`/api/repos/${repo}/${path}`, method, method === "POST" ? { text: "x" } : undefined), e, gh.fetchImpl, auth);
			assert.equal(r.status, 404, `${method} ${repo}/${path}`);
		}
	}
	assert.ok(gh.calls.length === 0);
	// Unscoped task routes are gone.
	assert.equal((await handleApi(req("/api/tasks"), e, gh.fetchImpl, devAuth)).status, 404);
	assert.equal((await handleApi(req("/api/tasks?repo=o/r"), e, gh.fetchImpl, devAuth)).status, 404);
});

test("revoked access makes a repository 404 within the cache window", async () => {
	const readable = ["o/r"];
	const gh = accessGitHub(readable, { states });
	assert.equal((await handleApi(req("/api/repos/o/r/tasks"), env, gh.fetchImpl, devAuth)).status, 200);
	readable.length = 0;
	clearVisibleCache(); // what 60 seconds do
	assert.equal((await handleApi(req("/api/repos/o/r/tasks"), env, gh.fetchImpl, devAuth)).status, 404);
	assert.equal((await handleApi(req("/api/repos/o/r/tasks/9/approve", "POST"), env, gh.fetchImpl, devAuth)).status, 404);
});

test("scoped routes use the repository's own installation token", async () => {
	const gh = accessGitHub(["o/r", "o/second"], { states });
	const minted: string[] = [];
	const auth: AuthFn = async (_e, _access, repo) => (minted.push(repo), { repo, token: `inst-${repo}` });
	const e = { ...env, DB: fakeDb(["o/r", "o/second"]) };
	const seen: { url: string; auth: string | undefined }[] = [];
	const fetchImpl: FetchFn = async (url, init) => (seen.push({ url, auth: header(init, "Authorization") }), gh.fetchImpl(url, init));
	const t = await handleApi(req("/api/repos/O/Second/tasks"), e, fetchImpl, auth);
	assert.equal(t.status, 200);
	// Feanor's own `.factory/` defaults are read with a token of their own.
	assert.deepEqual(minted.filter((r) => r !== "Jopgood/feanor"), ["o/second"]);
	const defaults = (s: { url: string }) => s.url.includes("/repos/Jopgood/feanor/");
	const inst = seen.filter((s) => s.auth !== "Bearer user-token" && !defaults(s));
	assert.ok(inst.length > 0 && inst.every((s) => s.auth === "Bearer inst-o/second"));
	assert.ok(seen.filter(defaults).every((s) => s.auth === "Bearer inst-Jopgood/feanor"));
	await handleApi(req("/api/repos/o/second/tasks/9/approve", "POST"), e, fetchImpl, auth);
	assert.ok(gh.calls.some((c) => c.path === "/repos/o/second/dispatches"));
});

test("the actor is the signed-in GitHub login", async () => {
	const gh = accessGitHub(["o/r"], { states });
	const ada = await cookieFor("ada", 2);
	await handleApi(req("/api/repos/o/r/tasks/9/approve", "POST", undefined, ada), env, gh.fetchImpl, devAuth);
	assert.deepEqual(gh.calls.find((c) => c.path.endsWith("/dispatches"))?.body?.client_payload, fromConsole(9, "approved", "ada"));
});

// ---------- all repositories ----------

const mine = (n: number, requester: string, extra: TaskState = {}): TaskState => ({ issue: n, next: "spec", waiting: "spec", request: `author: ${requester}`, thread: [], outputs: {}, runs: [], ...extra });

/** `GET /api/tasks?scope=all`. */
interface AllTasks {
	tasks: (TaskView & { repo: string })[];
	errors: { repo: string; message: string }[];
}

test("scope=all: waiting, running and failed tasks you requested, labelled by repository", async () => {
	const gh: Record<string, FakeGitHub> = {
		"o/r": fakeGitHub({
			states: {
				1: mine(1, "@james"),
				2: mine(2, "@ada"), // someone else's
				3: mine(3, "@james", { waiting: null, next: "spec", failed: { stage: "spec", error: "boom" } }),
				4: mine(4, "@james", { done: true }),
				5: { ...mine(5, "James"), linear: "l" }, // Linear: requester unknown on GitHub
				6: mine(6, "@james", { waiting: null }), // running
			},
			runs: [run(70, "factory #6 linear-comment")],
		}),
		"o/second": fakeGitHub({ states: { 1: mine(1, "@JAMES") } }),
	};
	const fetchImpl: FetchFn = async (url, init) => {
		const body = typeof init?.body === "string" ? init.body : "";
		const repo = /api\.github\.com\/repos\/([^/]+\/[^/]+)/.exec(url)?.[1] ?? `o/${/name":"(\w+)/.exec(body)?.[1]}`;
		const fake = header(init, "Authorization") === "Bearer user-token" ? accessGitHub(["o/r", "o/second"]) : gh[repo];
		if (!fake) throw new Error(`no fake GitHub for ${repo}`);
		return fake.fetchImpl(url, init);
	};
	const e = { ...env, DB: fakeDb(["o/r", "o/second"]) };
	const r = await handleApi(req("/api/tasks?scope=all"), e, fetchImpl, devAuth);
	const body = await r.json<AllTasks>();
	assert.deepEqual(body.errors, []);
	const rows = body.tasks.map((t) => `${t.repo}#${t.issue}:${t.status}`).sort();
	assert.deepEqual(rows, ["o/r#1:waiting", "o/r#3:failed", "o/r#5:waiting", "o/r#6:running", "o/second#1:waiting"]);
});

test("scope=all: one failing repository gives partial results and an error row", async () => {
	const good = fakeGitHub({ states: { 1: mine(1, "@james") } });
	const fetchImpl: FetchFn = async (url, init) => {
		if (header(init, "Authorization") === "Bearer user-token") return accessGitHub(["o/r", "o/bad"]).fetchImpl(url, init);
		if (url.includes("/o/bad") || /"name":"bad"/.test(typeof init?.body === "string" ? init.body : "")) return reply('{"message":"boom"}', false, 500);
		return good.fetchImpl(url, init);
	};
	const e = { ...env, DB: fakeDb(["o/r", "o/bad"]) };
	const body = await (await handleApi(req("/api/tasks?scope=all"), e, fetchImpl, devAuth)).json<AllTasks>();
	assert.deepEqual(body.tasks.map((t) => t.repo), ["o/r"]);
	assert.equal(body.errors.length, 1);
	assert.equal(body.errors[0]?.repo, "o/bad");
	assert.match(body.errors[0]?.message ?? "", /boom/);
});

test("scope=all: a repository that can't mint a token is an error row, the rest still load", async () => {
	const good = accessGitHub(["o/r", "o/nokey"], { states: { 1: mine(1, "@james") } });
	const auth: AuthFn = async (_e, _access, repo) => {
		if (repo === "o/nokey") throw new Error("not installed");
		return { repo, token: "t" };
	};
	const e = { ...env, DB: fakeDb(["o/r", "o/nokey"]) };
	const body = await (await handleApi(req("/api/tasks?scope=all"), e, good.fetchImpl, auth)).json<AllTasks>();
	assert.deepEqual(body.tasks.map((t) => t.repo), ["o/r"]);
	assert.deepEqual(body.errors.map((x) => x.repo), ["o/nokey"]);
});

test("a failed installation token is a 502 that names the repo, not the secret", async () => {
	const auth = async () => {
		throw new Error("the GitHub App is not installed on o/r");
	};
	const r = await handleApi(req("/api/repos/o/r/tasks"), env, fakeGitHub().fetchImpl, auth);
	assert.equal(r.status, 502);
	assert.match((await r.json<{ error: string }>()).error, /o\/r/);
});

// ---------- pull request panel ----------

const PR_URL = "https://github.com/o/r/pull/12";
const prStates: Record<number, TaskState> = {
	9: { ...states[9], outputs: { implement: { pr: PR_URL } } },
	8: states[8],
	5: { issue: 5, next: "end", done: true, request: "r", thread: [], outputs: { implement: { pr: "https://github.com/other/repo/pull/3" } }, runs: [] },
	4: { issue: 4, next: "implement", stopped: true, request: "r", thread: [], outputs: { implement: { pr: PR_URL } }, runs: [] },
};
const review = (o: Partial<Review> = {}): Review => ({ id: 1, user: { login: "ada", type: "User" }, author_association: "OWNER", state: "COMMENTED", body: "Please fix", submitted_at: "2026-12-01T10:00:00Z", html_url: `${PR_URL}#pullrequestreview-1`, ...o });
const thread = (o: Record<string, unknown>, ...comments: Record<string, unknown>[]) => ({ isResolved: false, comments: { nodes: comments.map((c, i) => ({ author: { login: "ada" }, body: "b", path: "a.ts", line: 3, url: `${PR_URL}#c${i}`, createdAt: "2026-12-01T10:00:00Z", pullRequestReview: { databaseId: 1 }, ...c })) }, ...o });

// A fake GitHub with a pull request on top of the task fake.
interface FakePrOptions {
	pr?: Record<string, unknown>;
	checks?: Record<string, unknown>[];
	runs?: Record<string, unknown>[];
	reviews?: Review[];
	threads?: Record<string, unknown>[];
	repo?: string;
	taskStates?: Record<number, TaskState>;
}
function fakePr({ pr = {}, checks = [], runs = [], reviews = [review()], threads = [], repo = "o/r", taskStates = prStates }: FakePrOptions = {}): FakeGitHub {
	const base = fakeGitHub({ states: taskStates });
	const fetchImpl: FetchFn = async (url, init = {}) => {
		const path = url.replace("https://api.github.com", "");
		if (path.startsWith(`/repos/${repo}/pulls/12/reviews`)) return reply(reviews);
		if (path === `/repos/${repo}/pulls/12`)
			return reply({ title: "Fix the gap", html_url: PR_URL, state: "open", draft: true, merged: false, head: { sha: "abc", ref: "f/9", repo: { full_name: repo } }, base: { repo: { full_name: repo } }, changed_files: 4, additions: 30, deletions: 7, ...pr });
		if (path.startsWith(`/repos/${repo}/commits/abc/check-runs`)) return reply({ check_runs: checks });
		if (path.startsWith(`/repos/${repo}/actions/runs?head_sha=abc`)) return reply({ workflow_runs: runs });
		const sent = sentJson<Call["body"]>(init);
		if (path === "/graphql" && sent?.query?.includes("reviewThreads")) {
			base.calls.push({ path, method: "POST", body: sent });
			return reply({ data: { repository: { pullRequest: { reviewThreads: { nodes: threads } } } } });
		}
		return base.fetchImpl(url, init);
	};
	return { fetchImpl, calls: base.calls };
}
const getPr = async (gh: FakeGitHub, issue = 9, e: Env = env, path = "") => {
	const r = await handleApi(req(`/api/repos/o/r/tasks/${issue}/pr${path}`), e, gh.fetchImpl, devAuth);
	return { status: r.status, body: await r.json<PullRequestPanel>() };
};

test("taskPullRequest takes the implement PR, and only one in the task's repository", () => {
	assert.deepEqual(taskPullRequest({ outputs: { implement: { pr: PR_URL } } }, "O/R"), { n: 12, url: PR_URL });
	assert.deepEqual(taskPullRequest({ outputs: { triage: { spec_pr: "https://github.com/o/r/pull/5" } } }, "o/r")?.n, 5);
	assert.equal(taskPullRequest({ outputs: { implement: { pr: "https://github.com/x/y/pull/1" } } }, "o/r"), null);
	assert.equal(taskPullRequest({ outputs: {} }, "o/r"), null);
});

test("trustedReview: humans with write access, not empty approvals", () => {
	assert.equal(trustedReview(review()), true);
	assert.equal(trustedReview(review({ state: "CHANGES_REQUESTED", body: "" })), true);
	assert.equal(trustedReview(review({ state: "APPROVED", body: "" })), false);
	assert.equal(trustedReview(review({ state: "APPROVED", body: "" }), true), true);
	assert.equal(trustedReview(review({ state: "APPROVED", body: "ok" })), true);
	assert.equal(trustedReview(review({ user: { login: "bot", type: "Bot" } })), false);
	assert.equal(trustedReview(review({ author_association: "NONE" })), false);
	assert.equal(trustedReview(review({ state: "DISMISSED" })), false);
});

test("GET /api/tasks/:issue/pr trims the PR, checks, threads and diff size", async () => {
	const gh = fakePr({
		checks: [
			{ name: "build", status: "completed", conclusion: "success", html_url: "u1" },
			{ name: "test", status: "completed", conclusion: "failure", html_url: "u2" },
			{ name: "lint", status: "in_progress", conclusion: null, html_url: "u3" },
		],
		threads: [
			thread({}, { body: "old", createdAt: "2026-12-01T09:00:00Z" }),
			thread({}, { body: "new", path: "b.ts", line: 9, createdAt: "2026-12-01T11:00:00Z" }),
			thread({ isResolved: true }, { body: "done" }),
		],
	});
	const { status, body } = await getPr(gh);
	assert.equal(status, 200);
	assert.deepEqual(body.pr, { number: 12, title: "Fix the gap", url: PR_URL, state: "draft", head: "f/9", fork: false, files: 4, additions: 30, deletions: 7 });
	assert.deepEqual(body.checks?.map((c) => c.state), ["passed", "failed", "pending"]);
	assert.equal(body.held, 0);
	assert.equal(body.threads?.open, 2);
	assert.deepEqual(body.threads?.latest.map((c) => [c.body, c.path, c.line]), [["new", "b.ts", 9], ["old", "a.ts", 3]]);
	assert.equal(body.review?.reviewer, "ada");
	assert.equal(body.review?.state, "commented");
});

test("PR states: ready, merged, closed", async () => {
	assert.equal((await getPr(fakePr({ pr: { draft: false } }))).body.pr?.state, "ready");
	clearCache();
	assert.equal((await getPr(fakePr({ pr: { state: "closed", merged: true } }))).body.pr?.state, "merged");
	clearCache();
	assert.equal((await getPr(fakePr({ pr: { state: "closed" } }))).body.pr?.state, "closed");
});

test("held checks show as held for approval, from check runs and from workflow runs", async () => {
	const gh = fakePr({
		checks: [{ name: "build", status: "completed", conclusion: "action_required", html_url: "https://github.com/o/r/actions/runs/7" }],
		runs: [{ name: "CI", conclusion: "action_required", html_url: "https://github.com/o/r/actions/runs/8" }, { name: "ok", conclusion: "success", html_url: "x" }],
	});
	const { body } = await getPr(gh);
	assert.equal(body.held, 2);
	assert.deepEqual(body.checks?.map((c) => [c.name, c.state, c.url]), [
		["build", "held", "https://github.com/o/r/actions/runs/7"],
		["CI", "held", "https://github.com/o/r/actions/runs/8"],
	]);
});

test("a task with no PR, or one in another repository, has pr: null and costs no PR calls", async () => {
	const gh = fakePr({ taskStates: { ...prStates } });
	assert.deepEqual((await getPr(gh, 8)).body, { pr: null });
	assert.deepEqual((await getPr(gh, 5)).body, { pr: null });
	assert.equal((await getPr(gh, 99)).status, 404);
	assert.ok(gh.calls.every((c) => !c.path.includes("/pulls/")));
});

test("an empty review: only bots, strangers or empty approvals means review is null", async () => {
	const gh = fakePr({ reviews: [review({ user: { login: "b", type: "Bot" } }), review({ id: 2, author_association: "NONE" }), review({ id: 3, state: "APPROVED", body: "" })] });
	const { body } = await getPr(gh);
	assert.equal(body.review, null);
	assert.equal(body.threads?.open, 0);
	clearCache();
	// An approval with only a line comment counts, and the newest review wins.
	const gh2 = fakePr({
		reviews: [review({ id: 1, submitted_at: "2026-12-01T10:00:00Z" }), review({ id: 2, state: "APPROVED", body: "", submitted_at: "2026-12-02T10:00:00Z" })],
		threads: [thread({}, { pullRequestReview: { databaseId: 2 } })],
	});
	assert.equal((await getPr(gh2)).body.review?.id, 2);
});

test("the PR route is cached like the tasks route", async () => {
	const gh = fakePr();
	await getPr(gh);
	const n = gh.calls.length;
	await getPr(gh);
	assert.equal(gh.calls.length, n);
});

test("the PR panel reads the task's repository in its route, with its installation token", async () => {
	const second = { ...prStates, 9: { ...prStates[9], outputs: { implement: { pr: "https://github.com/o/second/pull/12" } } } };
	const gh = fakePr({ repo: "o/second", taskStates: second });
	const seen: { url: string; auth: string | undefined }[] = [];
	const fetchImpl: FetchFn = async (url, init) => (header(init, "Authorization") !== "Bearer user-token" && seen.push({ url, auth: header(init, "Authorization") }), gh.fetchImpl(url, init));
	const auth: AuthFn = async (_e, _access, repo) => ({ repo, token: `inst-${repo}` });
	const hosted = { ...env, DB: fakeDb(["o/r", "o/second"]) };
	const ok = await handleApi(req("/api/repos/o/second/tasks/9/pr"), hosted, fetchImpl, auth);
	assert.equal((await ok.json<PullRequestPanel>()).pr?.number, 12);
	assert.ok(seen.filter((s) => !s.url.includes("/repos/Jopgood/feanor/")).every((s) => s.auth === "Bearer inst-o/second"));
	assert.ok(seen.some((s) => s.url.includes("/repos/o/second/pulls/12")));
	assert.ok(!seen.some((s) => s.url.includes("/repos/o/r/")));
	// The same task read as o/r names a PR in o/second, so it has none there.
	clearCache();
	const other = await handleApi(req("/api/repos/o/r/tasks/9/pr"), hosted, fetchImpl, auth);
	assert.deepEqual(await other.json(), { pr: null });
});

test("POST /api/tasks/:issue/review dispatches github-review to the task's repository", async () => {
	const gh = fakePr({ taskStates: { ...prStates, 9: { ...prStates[9], outputs: { implement: { pr: "https://github.com/o/second/pull/12" } } } }, repo: "o/second" });
	const auth: AuthFn = async (_e, _access, repo) => ({ repo, token: "t" });
	const hosted = { ...env, DB: fakeDb(["o/r", "o/second"]) };
	const r = await handleApi(req("/api/repos/o/second/tasks/9/review", "POST", {}), hosted, gh.fetchImpl, auth);
	assert.equal(r.status, 200);
	const sent = gh.calls.filter((c) => c.path.endsWith("/dispatches"));
	assert.deepEqual(sent.map((c) => c.path), ["/repos/o/second/dispatches"]);
	assert.deepEqual(sent[0]?.body, {
		event_type: "github-review",
		client_payload: { issue: 9, pr: 12, review: 1, reviewer: "ada", state: "commented", repo: "o/second" },
	});
});

test("sending a review is refused with no PR, no review, a closed or fork PR, or a stopped task", async () => {
	const post = (gh: FakeGitHub, issue = 9, e: Env = env) => handleApi(req(`/api/repos/o/r/tasks/${issue}/review`, "POST", {}), e, gh.fetchImpl, devAuth);
	const dispatches = (gh: FakeGitHub) => gh.calls.filter((c) => c.path.endsWith("/dispatches")).length;
	let gh = fakePr();
	assert.equal((await post(gh, 8)).status, 404);
	assert.equal((await post(gh, 4)).status, 409);
	assert.equal(dispatches(gh), 0);
	const cases: [FakePrOptions, number][] = [
		[{ reviews: [] }, 409],
		[{ pr: { state: "closed" } }, 409],
		[{ pr: { head: { sha: "abc", ref: "x", repo: { full_name: "f/r" } } } }, 409],
	];
	for (const [opts, status] of cases) {
		clearCache();
		gh = fakePr(opts);
		assert.equal((await post(gh)).status, status);
		assert.equal(dispatches(gh), 0);
	}
});

// ---------- isolation (specs/data-access-layer.md, Validation: Relay, /api isolation) ----------

test("a user who can push only to A sees no B data through any /api route", async () => {
	const DB = d1();
	DB.raw.exec("INSERT INTO installations VALUES (1, 'o/a'), (2, 'o/b')");
	DB.raw.exec("INSERT INTO workspaces (linear_org_id, app_token_enc) VALUES ('org-a', 'x'), ('org-b', 'x')");
	DB.raw.exec("INSERT INTO links VALUES ('org-a', 'ta', '', 'o/a'), ('org-b', 'tb', '', 'o/b')");
	for (const repo of ["o/a", "o/b"]) {
		DB.raw.exec(`INSERT INTO steps (repo, issue, stage, run_url, preset, worker, model, cost_usd, started_at, duration_ms, result) VALUES ('${repo}', 9, 'triage', 'u', 'p', 'w', 'm', 1, '2026-11-28T10:00:00Z', 1, 'end')`);
		DB.raw.exec(`INSERT INTO budgets VALUES ('${repo}', 9, 20, '2026-11-28T10:00:00Z')`);
	}
	const insert = DB.raw.prepare("INSERT INTO activity (id, at, level, source, kind, outcome, account, repo, issue, stage, message) VALUES (?, ?, 'error', 'runner', 'error', 'failed', ?, ?, ?, 'triage', ?)");
	insert.run("1", 1, "org-a", "o/a", 9, "row of A");
	insert.run("2", 2, "org-b", "o/b", 9, "row of B");
	insert.run("3", 3, "org-b", null, null, "row of B's workspace");
	insert.run("4", 4, "org-a", null, null, "row of A's workspace");
	const e: Env = testEnv({ TOKEN_ENCRYPTION_KEY: KEY, DB });
	const before = ["links", "routes", "steps", "budgets", "sessions", "task_origins"].map((t) => JSON.stringify(DB.raw.prepare(`SELECT * FROM ${t}`).all()));

	// GitHub: the user can push to A only; B's push check is the one call that may name B.
	const touchedB: string[] = [];
	const minted: string[] = [];
	const issues = Object.entries(states).map(([n, state]) => ({ number: Number(n), title: `Task ${n}`, url: `https://github.com/o/a/issues/${n}`, updatedAt: "2026-11-28T10:00:00Z", comments: { nodes: [{ databaseId: 1, body: writeState(state) }] } }));
	const fetchImpl: FetchFn = async (url, init = {}) => {
		const path = url.replace("https://api.github.com", "");
		const body = typeof init.body === "string" ? init.body : "";
		if (path === "/repos/o/a") return reply({ permissions: { push: true, admin: true } });
		if (path === "/repos/o/b") return reply({ permissions: { pull: true, push: false } });
		if (path.includes("o/b") || body.includes('"o"') && body.includes('"b"')) touchedB.push(`${init.method ?? "GET"} ${path}`);
		if (path === "/graphql") return reply({ data: { repository: { issues: { nodes: issues } } } });
		if (path.startsWith("/user/installations?")) return reply({ installations: [{ id: 1, account: { login: "o" } }, { id: 2, account: { login: "o" } }] });
		if (path.startsWith("/user/installations/1/")) return reply({ repositories: [{ full_name: "o/a", permissions: { admin: true } }] });
		if (path.startsWith("/user/installations/2/")) return reply({ repositories: [{ full_name: "o/b", permissions: { admin: false } }] });
		if (path.includes("/actions/runs")) return reply({ workflow_runs: [] });
		return reply({ message: "Not Found" }, false, 404);
	};
	const auth: AuthFn = async (_e, _access, repo) => {
		if (repo.toLowerCase() === "o/b") minted.push(repo);
		return { repo, token: `inst-${repo}` };
	};
	// Connected to A's Linear workspace.
	const plain = await sessionOf("james", 1);
	const c = consoleCookieWithOrg(e, plain, "org-a").split(";")[0] ?? "";
	const call = async (path: string, method = "GET", body?: unknown) => {
		const r = await handleApi(req(path, method, body, c), e, fetchImpl, auth);
		return { status: r.status, text: await r.text() };
	};

	assert.deepEqual(JSON.parse((await call("/api/repos")).text), { repos: ["o/a"] });
	const all = await call("/api/tasks?scope=all");
	assert.equal(all.status, 200);
	assert.ok(!all.text.includes("o/b"), all.text);

	// Every route under B: 404, reads and actions alike, whatever the case.
	for (const repo of ["o/b", "O/B"]) {
		for (const path of ["tasks", "tasks/9", "tasks/9/pr", "runs", "blueprint", "automations"])
			assert.deepEqual(await call(`/api/repos/${repo}/${path}`), { status: 404, text: JSON.stringify({ error: "Not found." }) }, `GET ${repo}/${path}`);
		for (const action of ["reply", "approve", "retry", "stop", "review"])
			assert.equal((await call(`/api/repos/${repo}/tasks/9/${action}`, "POST", { text: "x" })).status, 404, `POST ${repo} ${action}`);
		for (const [method, path, body] of [
			["GET", ""], ["GET", "/secret-key"], ["PUT", "/link", { team: "tb" }], ["DELETE", "/link"],
			["POST", "/setup-pr"], ["POST", "/setup-pr/merge", { number: 1 }], ["PUT", "/secret", { name: "ANTHROPIC_API_KEY", encrypted_value: "x", key_id: "k" }],
		] as [string, string, unknown?][])
			assert.equal((await call(`/api/projects/${repo}${path}`, method, body)).status, 404, `${method} projects ${repo}${path}`);
	}
	// A's own detail has only A's steps.
	const detail = JSON.parse((await call("/api/repos/o/a/tasks/9")).text) as TaskDetail; // the route's own JSON
	assert.equal(detail.steps.length, 1);

	// The project list: B is the user's on GitHub, but its link in D1 isn't theirs to see.
	const projects = JSON.parse((await call("/api/projects")).text) as { repos: { repo: string; linked: boolean }[] }; // the route's own JSON
	assert.deepEqual(projects.repos.map((r) => [r.repo, r.linked]), [["o/a", true], ["o/b", false]]);

	// The activity log, unfiltered or asking for B, with every filter: A's rows and A's workspace's only.
	for (const q of ["", "?repo=o/b", "?repo=O/B,o/a", "?issue=9", "?level=error", "?stage=triage", "?_meta=true&size=200", "?direction=prev&cursor=0"]) {
		const r = await call(`/api/activity${q}`);
		assert.equal(r.status, 200, q);
		assert.ok(!r.text.includes("o/b") && !r.text.includes("org-b") && !r.text.includes("row of B"), `${q}: ${r.text}`);
	}
	const rows = JSON.parse((await call("/api/activity")).text) as { data: { message: string }[] }; // the route's own JSON
	// The routes above log rows of their own (o/a's); the seeded ones are these.
	const seeded = (data: { message: string }[]) => data.map((r) => r.message).filter((m) => m.startsWith("row of"));
	assert.deepEqual(seeded(rows.data), ["row of A's workspace", "row of A"]);
	// Without Connect Linear, no row with no repository at all.
	clearVisibleCache();
	const unconnected = await handleApi(req("/api/activity", "GET", undefined, await cookieFor("james", 1)), e, fetchImpl, auth);
	assert.deepEqual(seeded(((await unconnected.json()) as { data: { message: string }[] }).data), ["row of A"]); // the route's own JSON

	assert.deepEqual(touchedB, [], "nothing but the push check asked GitHub about B");
	assert.deepEqual(minted, [], "no token was minted for B");
	assert.deepEqual(["links", "routes", "steps", "budgets", "sessions", "task_origins"].map((t) => JSON.stringify(DB.raw.prepare(`SELECT * FROM ${t}`).all())), before, "no B row was written or removed");
});
