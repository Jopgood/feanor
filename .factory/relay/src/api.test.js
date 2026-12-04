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
	taskPullRequest,
	trustedReview,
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
		if (/^\/repos\/[^/]+\/[^/]+\/actions\/runs\?per_page/.test(path)) return reply({ workflow_runs: runs });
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
	const gh = fakeGitHub({ states, runs: [run(55, "factory #9 linear-issue", "completed"), run(56, "factory")] });
	const { runs } = await (await handleApi(req("/api/runs"), env, gh.fetchImpl, devAuth)).json();
	assert.equal(runs[0].issue, 9);
	assert.equal(runs[0].status, "success");
	assert.equal(runs[0].durationSec, 90);
	assert.equal(runs[1].issue, null);
	assert.equal(runs.length, 2);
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

// Which workflow file calls the factory doesn't matter: runs are found by name.
for (const caller of ["factory.yml", "factory-self.yml"]) {
	const callerRuns = () => [
		{ ...run(60, "factory #8 linear-comment"), path: `.github/workflows/${caller}` },
		{ ...run(61, "factory #8 console-stop"), path: `.github/workflows/${caller}` },
		{ ...run(63, "ci"), path: ".github/workflows/ci.yml" },
	];

	test(`runs are listed when the caller is ${caller}`, async () => {
		const gh = fakeGitHub({ states, runs: callerRuns() });
		const { runs } = await (await handleApi(req("/api/runs"), env, gh.fetchImpl, devAuth)).json();
		assert.deepEqual(runs.map((r) => r.id), [60, 61]);
	});

	test(`stop cancels the in-flight run when the caller is ${caller}`, async () => {
		const gh = fakeGitHub({ states, runs: callerRuns() });
		const r = await handleApi(req("/api/tasks/8/stop", "POST", {}), env, gh.fetchImpl, devAuth);
		assert.deepEqual(await r.json(), { ok: true, cancelled: 1 });
		assert.deepEqual(gh.calls.filter((c) => c.path.endsWith("/cancel")).map((c) => c.path), ["/repos/o/r/actions/runs/60/cancel"]);
	});
}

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

// ---------- pull request panel ----------

const PR_URL = "https://github.com/o/r/pull/12";
const prStates = {
	9: { ...states[9], outputs: { implement: { pr: PR_URL } } },
	8: states[8],
	5: { issue: 5, next: "end", done: true, request: "r", thread: [], outputs: { implement: { pr: "https://github.com/other/repo/pull/3" } }, runs: [] },
	4: { issue: 4, next: "implement", stopped: true, request: "r", thread: [], outputs: { implement: { pr: PR_URL } }, runs: [] },
};
const review = (o) => ({ id: 1, user: { login: "ada", type: "User" }, author_association: "OWNER", state: "COMMENTED", body: "Please fix", submitted_at: "2026-12-01T10:00:00Z", html_url: `${PR_URL}#pullrequestreview-1`, ...o });
const thread = (o, ...comments) => ({ isResolved: false, comments: { nodes: comments.map((c, i) => ({ author: { login: "ada" }, body: "b", path: "a.ts", line: 3, url: `${PR_URL}#c${i}`, createdAt: "2026-12-01T10:00:00Z", pullRequestReview: { databaseId: 1 }, ...c })) }, ...o });

// A fake GitHub with a pull request on top of the task fake.
function fakePr({ pr = {}, checks = [], runs = [], reviews = [review()], threads = [], repo = "o/r", taskStates = prStates } = {}) {
	const base = fakeGitHub({ states: taskStates });
	const fetchImpl = async (url, init = {}) => {
		const path = url.replace("https://api.github.com", "");
		if (path.startsWith(`/repos/${repo}/pulls/12/reviews`)) return fetchImpl.reply(reviews);
		if (path === `/repos/${repo}/pulls/12`)
			return fetchImpl.reply({ title: "Fix the gap", html_url: PR_URL, state: "open", draft: true, merged: false, head: { sha: "abc", ref: "f/9", repo: { full_name: repo } }, base: { repo: { full_name: repo } }, changed_files: 4, additions: 30, deletions: 7, ...pr });
		if (path.startsWith(`/repos/${repo}/commits/abc/check-runs`)) return fetchImpl.reply({ check_runs: checks });
		if (path.startsWith(`/repos/${repo}/actions/runs?head_sha=abc`)) return fetchImpl.reply({ workflow_runs: runs });
		if (path === "/graphql" && JSON.parse(init.body).query.includes("reviewThreads")) {
			base.calls.push({ path, method: "POST", body: JSON.parse(init.body) });
			return fetchImpl.reply({ data: { repository: { pullRequest: { reviewThreads: { nodes: threads } } } } });
		}
		return base.fetchImpl(url, init);
	};
	fetchImpl.reply = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
	return { fetchImpl, calls: base.calls };
}
const getPr = async (gh, issue = 9, e = env, path = "") => {
	const r = await handleApi(req(`/api/tasks/${issue}/pr${path}`), e, gh.fetchImpl, devAuth);
	return { status: r.status, body: await r.json() };
};

test("taskPullRequest takes the implement PR, and only one in the task's repository", () => {
	assert.deepEqual(taskPullRequest({ outputs: { implement: { pr: PR_URL } } }, "O/R"), { n: 12, url: PR_URL });
	assert.deepEqual(taskPullRequest({ outputs: { triage: { spec_pr: "https://github.com/o/r/pull/5" } } }, "o/r").n, 5);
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
	assert.deepEqual(body.checks.map((c) => c.state), ["passed", "failed", "pending"]);
	assert.equal(body.held, 0);
	assert.equal(body.threads.open, 2);
	assert.deepEqual(body.threads.latest.map((c) => [c.body, c.path, c.line]), [["new", "b.ts", 9], ["old", "a.ts", 3]]);
	assert.equal(body.review.reviewer, "ada");
	assert.equal(body.review.state, "commented");
});

test("PR states: ready, merged, closed", async () => {
	assert.equal((await getPr(fakePr({ pr: { draft: false } }))).body.pr.state, "ready");
	clearCache();
	assert.equal((await getPr(fakePr({ pr: { state: "closed", merged: true } }))).body.pr.state, "merged");
	clearCache();
	assert.equal((await getPr(fakePr({ pr: { state: "closed" } }))).body.pr.state, "closed");
});

test("held checks show as held for approval, from check runs and from workflow runs", async () => {
	const gh = fakePr({
		checks: [{ name: "build", status: "completed", conclusion: "action_required", html_url: "https://github.com/o/r/actions/runs/7" }],
		runs: [{ name: "CI", conclusion: "action_required", html_url: "https://github.com/o/r/actions/runs/8" }, { name: "ok", conclusion: "success", html_url: "x" }],
	});
	const { body } = await getPr(gh);
	assert.equal(body.held, 2);
	assert.deepEqual(body.checks.map((c) => [c.name, c.state, c.url]), [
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
	assert.equal(body.threads.open, 0);
	clearCache();
	// An approval with only a line comment counts, and the newest review wins.
	const gh2 = fakePr({
		reviews: [review({ id: 1, submitted_at: "2026-12-01T10:00:00Z" }), review({ id: 2, state: "APPROVED", body: "", submitted_at: "2026-12-02T10:00:00Z" })],
		threads: [thread({}, { pullRequestReview: { databaseId: 2 } })],
	});
	assert.equal((await getPr(gh2)).body.review.id, 2);
});

test("the PR route is cached like the tasks route", async () => {
	const gh = fakePr();
	await getPr(gh);
	const n = gh.calls.length;
	await getPr(gh);
	assert.equal(gh.calls.length, n);
});

test("the PR panel reads the task's repository passed in with ?repo, with its installation token", async () => {
	const second = { ...prStates, 9: { ...prStates[9], outputs: { implement: { pr: "https://github.com/o/second/pull/12" } } } };
	const gh = fakePr({ repo: "o/second", taskStates: second });
	const seen = [];
	const fetchImpl = async (url, init) => (seen.push({ url, auth: init.headers.Authorization }), gh.fetchImpl(url, init));
	const auth = async (_e, repo) => ({ repo, token: `inst-${repo}` });
	const hosted = { DB: fakeDb(["o/r", "o/second"]), CONSOLE_USER: "James" };
	const ok = await handleApi(req("/api/tasks/9/pr?repo=o/second"), hosted, fetchImpl, auth);
	assert.equal((await ok.json()).pr.number, 12);
	assert.ok(seen.every((s) => s.auth === "Bearer inst-o/second"));
	assert.ok(seen.some((s) => s.url.includes("/repos/o/second/pulls/12")));
	assert.ok(!seen.some((s) => s.url.includes("/repos/o/r/")));
	// The same task read as o/r names a PR in o/second, so it has none there.
	clearCache();
	const other = await handleApi(req("/api/tasks/9/pr?repo=o/r"), hosted, fetchImpl, auth);
	assert.deepEqual(await other.json(), { pr: null });
});

test("POST /api/tasks/:issue/review dispatches github-review to the task's repository", async () => {
	const gh = fakePr({ taskStates: { ...prStates, 9: { ...prStates[9], outputs: { implement: { pr: "https://github.com/o/second/pull/12" } } } }, repo: "o/second" });
	const auth = async (_e, repo) => ({ repo, token: "t" });
	const hosted = { DB: fakeDb(["o/r", "o/second"]), CONSOLE_USER: "James" };
	const r = await handleApi(req("/api/tasks/9/review?repo=o/second", "POST", {}), hosted, gh.fetchImpl, auth);
	assert.equal(r.status, 200);
	const sent = gh.calls.filter((c) => c.path.endsWith("/dispatches"));
	assert.deepEqual(sent.map((c) => c.path), ["/repos/o/second/dispatches"]);
	assert.deepEqual(sent[0].body, {
		event_type: "github-review",
		client_payload: { issue: 9, pr: 12, review: 1, reviewer: "ada", state: "commented", repo: "o/second" },
	});
});

test("sending a review is refused with no PR, no review, a closed or fork PR, a stopped task or no user", async () => {
	const post = (gh, issue = 9, e = env) => handleApi(req(`/api/tasks/${issue}/review`, "POST", {}), e, gh.fetchImpl, devAuth);
	const dispatches = (gh) => gh.calls.filter((c) => c.path.endsWith("/dispatches")).length;
	let gh = fakePr();
	assert.equal((await post(gh, 8)).status, 404);
	assert.equal((await post(gh, 9, { ...env, CONSOLE_USER: "" })).status, 403);
	assert.equal((await post(gh, 4)).status, 409);
	assert.equal(dispatches(gh), 0);
	for (const [opts, status] of [
		[{ reviews: [] }, 409],
		[{ pr: { state: "closed" } }, 409],
		[{ pr: { head: { sha: "abc", ref: "x", repo: { full_name: "f/r" } } } }, 409],
	]) {
		clearCache();
		gh = fakePr(opts);
		assert.equal((await post(gh)).status, status);
		assert.equal(dispatches(gh), 0);
	}
});
