import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { writeState } from "../../runner/state.mjs";
import {
	clearCache,
	deriveStatus,
	handleApi,
	isLocal,
	parseAutomation,
	parseRunName,
	resolveRepo,
	runStatus,
	stageProgress,
} from "./api.js";

beforeEach(clearCache);

test("isLocal accepts only localhost hosts and origins", () => {
	const r = (url, origin) => ({ url, headers: new Headers(origin ? { origin } : {}) });
	assert.equal(isLocal(r("http://localhost:8787/api/tasks")), true);
	assert.equal(isLocal(r("http://127.0.0.1:8787/api/tasks", "http://localhost:5173")), true);
	assert.equal(isLocal(r("https://console.example.com/api/tasks")), false);
	assert.equal(isLocal(r("http://localhost:8787/api/tasks", "https://evil.example")), false);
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
	assert.match(died.error, /died/);
});

test("stageProgress marks stages before, at and after the current one", () => {
	const stages = ["triage", "spec", "implement", "handoff"];
	const p = stageProgress(stages, { waiting: "spec" }, "waiting").map((s) => s.status);
	assert.deepEqual(p, ["done", "waiting", "pending", "pending"]);
	const f = stageProgress(stages, { failed: { stage: "implement" }, waiting: "implement" }, "failed").map((s) => s.status);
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
function fakeGitHub({ runs = [], states = {} } = {}) {
	const calls = [];
	const issues = Object.entries(states).map(([n, state]) => ({
		number: Number(n),
		title: `Task ${n}`,
		url: `https://github.com/o/r/issues/${n}`,
		updatedAt: "2026-11-28T10:00:00Z",
		comments: { nodes: [{ databaseId: 1, body: writeState(state) }] },
	}));
	const reply = (data, ok = true, status = 200) => ({
		ok,
		status,
		json: async () => data,
		text: async () => (typeof data === "string" ? data : JSON.stringify(data)),
	});
	const fetchImpl = async (url, init = {}) => {
		const path = url.replace("https://api.github.com", "");
		calls.push({ path, method: init.method ?? "GET", body: init.body && JSON.parse(init.body) });
		if (path === "/graphql") return reply({ data: { repository: { issues: { nodes: issues } } } });
		if (path.includes("/actions/workflows/")) return reply({ workflow_runs: runs });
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

const devAuth = async (_env, repo) => ({ repo, token: "tok-secret" });
const env = { GITHUB_REPO: "o/r", CONSOLE_USER: "James" };
const req = (path, method = "GET", body) =>
	new Request(`http://localhost:8787${path}`, { method, body: body && JSON.stringify(body) });
const states = {
	9: { issue: 9, next: "spec", waiting: "spec", request: "author: James\nURL: https://linear.app/x/issue/JOP-1/t", thread: [{ from: "factory/spec", text: "Q?" }], outputs: {}, runs: ["https://github.com/o/r/actions/runs/55"], linear: "l" },
	8: { issue: 8, next: "spec", waiting: null, request: "r", thread: [], outputs: {}, runs: [] },
	7: { issue: 7, next: "end", done: true, request: "r", thread: [], outputs: {}, runs: [] },
};
const run = (id, name, status = "in_progress") => ({ id, name, status, html_url: `https://github.com/o/r/actions/runs/${id}`, event: "repository_dispatch", created_at: "2026-11-28T10:00:00Z", run_started_at: "2026-11-28T10:00:00Z", updated_at: "2026-11-28T10:01:30Z", conclusion: status === "completed" ? "success" : null });

test("GET /api/tasks derives status from state and runs", async () => {
	const gh = fakeGitHub({ states, runs: [run(60, "factory #8 linear-comment")] });
	const r = await handleApi(req("/api/tasks"), env, gh.fetchImpl, devAuth);
	const { tasks } = await r.json();
	const by = Object.fromEntries(tasks.map((t) => [t.issue, t]));
	assert.equal(by[9].status, "waiting");
	assert.equal(by[9].question, "Q?");
	assert.equal(by[9].source, "Linear");
	assert.equal(by[9].linearUrl, "https://linear.app/x/issue/JOP-1/t");
	assert.equal(by[8].status, "running");
	assert.equal(by[7].status, "done");
	assert.equal(by[9].progress[1].status, "waiting");
});

test("GET /api/runs joins stage from task state", async () => {
	const gh = fakeGitHub({ states, runs: [run(55, "factory #9 linear-issue", "completed"), run(56, "ci")] });
	const { runs } = await (await handleApi(req("/api/runs"), env, gh.fetchImpl, devAuth)).json();
	assert.equal(runs[0].issue, 9);
	assert.equal(runs[0].status, "success");
	assert.equal(runs[0].durationSec, 90);
	assert.equal(runs[1].issue, null);
});

test("GET /api/blueprint and /api/automations read .factory", async () => {
	const gh = fakeGitHub();
	const bp = await (await handleApi(req("/api/blueprint"), env, gh.fetchImpl, devAuth)).json();
	assert.deepEqual(bp.stages.map((s) => s.name), ["triage", "spec"]);
	assert.equal(bp.stages[1].instructions, "hello");
	assert.equal(bp.workers[0].model, "sonnet");
	const { automations } = await (await handleApi(req("/api/automations"), env, gh.fetchImpl, devAuth)).json();
	assert.equal(automations[0].enabled, false);
});

test("reply, approve and retry dispatch console events with the actor", async () => {
	const gh = fakeGitHub({ states: { ...states, 6: { issue: 6, next: "x", waiting: "x", failed: { stage: "x", error: "e" }, thread: [], outputs: {}, runs: [] } } });
	const post = (p, b) => handleApi(req(p, "POST", b), env, gh.fetchImpl, devAuth);
	assert.equal((await post("/api/tasks/9/reply", { text: " hi " })).status, 200);
	assert.equal((await post("/api/tasks/9/approve")).status, 200);
	assert.equal((await post("/api/tasks/6/retry")).status, 200);
	const sent = gh.calls.filter((c) => c.path.endsWith("/dispatches")).map((c) => c.body);
	assert.deepEqual(sent, [
		{ event_type: "console-reply", client_payload: { issue: 9, actor: "James", text: "hi" } },
		{ event_type: "console-approve", client_payload: { issue: 9, actor: "James" } },
		{ event_type: "console-retry", client_payload: { issue: 6, actor: "James" } },
	]);
});

test("actions are validated", async () => {
	const gh = fakeGitHub({ states });
	const post = (p, b, e = env) => handleApi(req(p, "POST", b), e, gh.fetchImpl, devAuth);
	assert.equal((await post("/api/tasks/9/reply", { text: "  " })).status, 400);
	assert.equal((await post("/api/tasks/99/reply", { text: "x" })).status, 404);
	assert.equal((await post("/api/tasks/9/retry")).status, 409);
	assert.equal((await post("/api/tasks/9/stop")).status, 409);
	assert.equal((await post("/api/tasks/7/approve")).status, 409);
	assert.equal((await post("/api/tasks/abc/reply", { text: "x" })).status, 400);
	const noUser = await post("/api/tasks/9/reply", { text: "x" }, { ...env, CONSOLE_USER: "" });
	assert.equal(noUser.status, 403);
	assert.match((await noUser.json()).error, /CONSOLE_USER/);
	assert.equal(gh.calls.filter((c) => c.path.endsWith("/dispatches")).length, 0);
});

test("stop dispatches console-stop and cancels the in-flight run", async () => {
	const gh = fakeGitHub({ states, runs: [run(60, "factory #8 linear-comment"), run(61, "factory #8 console-stop"), run(62, "factory #9 x")] });
	const r = await handleApi(req("/api/tasks/8/stop", "POST", {}), env, gh.fetchImpl, devAuth);
	assert.deepEqual(await r.json(), { ok: true, cancelled: 1 });
	assert.deepEqual(gh.calls.filter((c) => c.path.endsWith("/cancel")).map((c) => c.path), ["/repos/o/r/actions/runs/60/cancel"]);
	assert.equal(gh.calls.find((c) => c.path.endsWith("/dispatches")).body.event_type, "console-stop");
});

test("non-local requests are refused and errors never leak the token", async () => {
	const gh = fakeGitHub();
	const remote = new Request("https://console.example.com/api/tasks");
	assert.equal((await handleApi(remote, env, gh.fetchImpl, devAuth)).status, 403);
	assert.equal(gh.calls.length, 0);
	const bad = fakeGitHub();
	bad.fetchImpl = async () => ({ ok: false, status: 401, text: async () => '{"message":"Bad credentials"}' });
	const r = await handleApi(req("/api/tasks"), env, bad.fetchImpl, devAuth);
	const body = await r.text();
	assert.equal(r.status, 502);
	assert.match(body, /Bad credentials/);
	assert.ok(!body.includes("tok-secret"));
});

// A fake D1 holding `links` rows in insertion order.
const fakeDb = (links) => ({
	prepare: (sql) => ({
		bind: (...args) => ({ first: async () => pick(sql, links, args) }),
		first: async () => pick(sql, links, []),
	}),
});
const pick = (sql, links, args) =>
	sql.includes("lower(repo)") ? links.find((r) => r.toLowerCase() === args[0]) && { repo: links.find((r) => r.toLowerCase() === args[0]) } : links[0] ? { repo: links[0] } : null;

test("resolveRepo: ?repo must be linked, else GITHUB_REPO, else the first link", async () => {
	const DB = fakeDb(["Acme/First", "acme/second"]);
	assert.equal(await resolveRepo({ DB }, "acme/SECOND"), "acme/second");
	await assert.rejects(resolveRepo({ DB }, "acme/other"), { status: 404 });
	await assert.rejects(resolveRepo({ DB }, "not a repo"), { status: 404 });
	assert.equal(await resolveRepo({ DB, GITHUB_REPO: "dev/repo" }), "dev/repo");
	assert.equal(await resolveRepo({ DB }), "Acme/First");
	await assert.rejects(resolveRepo({ DB: fakeDb([]) }), { status: 404 });
	await assert.rejects(resolveRepo({}), { status: 404 });
});

test("hosted /api: ?repo and the first-linked fallback use installation tokens", async () => {
	const gh = fakeGitHub({ states });
	const minted = [];
	const auth = async (_env, repo) => (minted.push(repo), { repo, token: `inst-${repo}` });
	const hosted = { DB: fakeDb(["o/r", "o/second"]), CONSOLE_USER: "James" };
	const seen = [];
	const fetchImpl = async (url, init) => (seen.push({ url, auth: init.headers.Authorization }), gh.fetchImpl(url, init));

	assert.equal((await (await handleApi(req("/api/me"), hosted, fetchImpl, auth)).json()).repo, "o/r");
	const t = await handleApi(req("/api/tasks?repo=o/second"), hosted, fetchImpl, auth);
	assert.equal(t.status, 200);
	assert.deepEqual(minted, ["o/r", "o/second"]);
	assert.ok(seen.length > 0 && seen.every((s) => s.auth === "Bearer inst-o/second"));
	assert.ok(seen.some((s) => s.url.includes("/repos/o/second/actions/")));

	// Dispatches go to the resolved repository, with CONSOLE_USER as the actor.
	await handleApi(req("/api/tasks/9/approve?repo=o/second", "POST"), hosted, fetchImpl, auth);
	assert.ok(gh.calls.some((c) => c.path === "/repos/o/second/dispatches" && c.body.client_payload.actor === "James"));
});

test("/api returns 404 for an unlinked repo without calling GitHub", async () => {
	const gh = fakeGitHub({ states });
	const auth = async () => assert.fail("no token for an unlinked repo");
	const r = await handleApi(req("/api/tasks?repo=evil/repo"), { DB: fakeDb(["o/r"]) }, gh.fetchImpl, auth);
	assert.equal(r.status, 404);
	assert.equal(gh.calls.length, 0);
});

test("/api uses GITHUB_REPO when set and 404s when nothing is linked", async () => {
	const gh = fakeGitHub({ states });
	const dev = await handleApi(req("/api/tasks"), { ...env, DB: fakeDb(["o/other"]) }, gh.fetchImpl, devAuth);
	assert.equal(dev.status, 200);
	assert.ok(gh.calls.every((c) => !c.path.includes("o/other")));
	const none = { DB: fakeDb([]) };
	assert.equal((await handleApi(req("/api/tasks"), none, gh.fetchImpl, devAuth)).status, 404);
	const me = await handleApi(req("/api/me"), none, gh.fetchImpl, devAuth);
	assert.deepEqual(await me.json(), { user: null, repo: null });
});

test("a failed installation token is a 502 that names the repo, not the secret", async () => {
	const auth = async () => {
		throw new Error("the GitHub App is not installed on o/r");
	};
	const r = await handleApi(req("/api/tasks"), env, fakeGitHub().fetchImpl, auth);
	assert.equal(r.status, 502);
	assert.match((await r.json()).error, /o\/r/);
});
