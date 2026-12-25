// `GET /api/activity` through the console API, and the rows console actions write.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { writeState } from "../../runner/state.ts";
import type { TaskState } from "../../runner/schemas/state.ts";
import { clearCache, handleApi } from "./api.ts";
import { consoleCookie, consoleCookieWithOrg, readConsoleSession } from "./console-session.ts";
import { clearVisibleCache } from "./data/user-access.ts";
import { INSERT_ACTIVITY } from "./data/activity.ts";
import { ACTIVITY_COLUMNS, activityRow } from "./log.ts";
import { d1, reply, sentJson } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import type { ActivityEntry, ActivityList, LinkedActivityView } from "./types/activity.ts";
import type { AuthFn } from "./types/config.ts";
import type { FetchFn } from "./types/fetch.ts";

const KEY = "test-key";
const auth: AuthFn = async (_env, _access, repo) => ({ repo, token: "app-token" });

beforeEach(() => {
	clearCache();
	clearVisibleCache();
});

const states: Record<number, TaskState> = {
	9: { issue: 9, next: "spec", waiting: "spec", linear: "l9", request: "author: James\nURL: https://linear.app/x/issue/JOP-9/t", thread: [], outputs: {}, runs: [] },
};

/** o/r is the user's; o/secret is linked and installed, but the user can't push to it. */
function world() {
	const env: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: KEY, LINEAR_CLIENT_ID: "c" };
	env.DB.raw.exec("INSERT INTO workspaces (linear_org_id, app_token_enc) VALUES ('org1', 'x'), ('org2', 'x')");
	env.DB.raw.exec("INSERT INTO links VALUES ('org1', 't1', '', 'o/r'), ('org2', 't2', '', 'o/secret')");
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r'), (1, 'o/secret')");
	const insert = env.DB.raw.prepare(INSERT_ACTIVITY);
	const seed = (min: number, e: Partial<ActivityEntry>) => {
		const entry = { level: "info", source: "runner", kind: "error", outcome: "ok", message: `at ${min}`, data: { where: "seed" }, ...e } as ActivityEntry; // a whole entry with the seed's fields over it
		const row = activityRow(entry, entry.data ?? {}, 1_800_000_000_000 + min * 60_000);
		insert.run(...ACTIVITY_COLUMNS.map((c) => row[c]));
	};
	seed(1, { repo: "o/r", issue: 9 });
	seed(2, { repo: "o/r", issue: 9, level: "error" });
	seed(3, { repo: "o/secret", issue: 9, level: "error" });
	seed(4, { account: "org2", level: "warn" });
	const dispatches: unknown[] = [];
	const issues = Object.entries(states).map(([n, state]) => ({
		number: Number(n), title: `Task ${n}`, url: `https://github.com/o/r/issues/${n}`, updatedAt: "2026-11-28T10:00:00Z",
		comments: { nodes: [{ databaseId: 1, body: writeState(state) }] },
	}));
	const fetchImpl: FetchFn = async (url, init = {}) => {
		const path = url.replace("https://api.github.com", "");
		if (path === "/repos/o/r") return reply({ permissions: { push: true } });
		if (path === "/repos/o/secret") return reply({ permissions: { pull: true, push: false } });
		if (path === "/graphql") return reply({ data: { repository: { issues: { nodes: issues } } } });
		if (path.includes("/actions/runs")) return reply({ workflow_runs: [] });
		if (path.endsWith("/dispatches")) {
			dispatches.push(sentJson(init));
			return reply("", true, 204);
		}
		return reply({ message: "Not Found" }, false, 404);
	};
	return { env, fetchImpl, dispatches };
}

const cookie = (await consoleCookie({ DB: d1(), TOKEN_ENCRYPTION_KEY: KEY }, { login: "james", id: 1, token: "user-token" })).split(";")[0] ?? "";
const req = (path: string, method = "GET", body?: unknown, as = cookie) =>
	new Request(`https://console.example.com${path}`, { method, headers: { cookie: as }, body: body === undefined ? undefined : JSON.stringify(body) });
/** The same user after Connect Linear with workspace org1. */
const session = readConsoleSession({ DB: d1(), TOKEN_ENCRYPTION_KEY: KEY }, new Request("https://console.example.com", { headers: { cookie } }));
if (!session) throw new Error("the test session didn't verify");
const linearCookie = consoleCookieWithOrg({ DB: d1(), TOKEN_ENCRYPTION_KEY: KEY }, session, "org1").split(";")[0] ?? "";

test("GET /api/activity returns only the repositories the session sees, whatever the filters", async () => {
	const { env, fetchImpl } = world();
	const get = async (q: string) => {
		const r = await handleApi(req(`/api/activity${q}`), env, fetchImpl, auth);
		assert.equal(r.status, 200, q);
		return r.json<ActivityList>();
	};
	const all = await get("?scope=all");
	assert.deepEqual(all.data.map((r) => r.message), ["at 2", "at 1"]);
	assert.equal(all.data[0]?.at, new Date(1_800_000_000_000 + 2 * 60_000).toISOString());
	assert.equal((await get("?repo=o/secret")).data.length, 0);
	assert.equal((await get("?repo=o/secret&level=error&issue=9")).data.length, 0);
	assert.deepEqual((await get("?repo=o/r&level=error")).data.map((r) => r.message), ["at 2"]);
	// Unknown parameters (the table's view state) are ignored.
	assert.equal((await get("?uuid=x&live=true&__dtf_unknown_param=1")).data.length, 2);
});

test("each row carries its links: the task through its integration's describe, the issue and the run", async () => {
	const { env, fetchImpl } = world();
	env.DB.raw.exec("DELETE FROM activity");
	const insert = env.DB.raw.prepare(INSERT_ACTIVITY);
	const at = 1_800_000_000_000;
	const rows: [number, ActivityEntry][] = [
		[3, { level: "info", source: "runner", kind: "run.started", outcome: "ok", message: "linear", repo: "o/r", issue: 9, run_id: "77", integration: "linear", external_ref: "JOP-9" }],
		[2, { level: "info", source: "github", kind: "webhook.received", outcome: "ok", message: "github", repo: "o/r", issue: 9, integration: "github" }],
		[1, { level: "warn", source: "linear", kind: "webhook.ignored", outcome: "skipped", message: "no task", account: "org1", data: { reason: "no team" } }],
	];
	for (const [min, e] of rows) {
		const row = activityRow(e, e.data ?? {}, at + min * 60_000);
		insert.run(...ACTIVITY_COLUMNS.map((c) => row[c]));
	}
	const get = async (as = linearCookie) => (await (await handleApi(req("/api/activity?scope=all", "GET", undefined, as), env, fetchImpl, auth)).json<{ data: LinkedActivityView[] }>()).data;
	const byMessage = (data: LinkedActivityView[]) => Object.fromEntries(data.map((r) => [r.message, r.links]));
	delete env.LINEAR_CLIENT_ID;
	// Linear isn't set up on this relay, so its rows have no task link; GitHub is.
	env.GITHUB_APP_ID = "1";
	env.GITHUB_APP_PRIVATE_KEY = "k";
	assert.deepEqual(byMessage(await get()), {
		linear: { task: null, issue: "https://github.com/o/r/issues/9", run: "https://github.com/o/r/actions/runs/77", trace: null },
		github: { task: { label: "o/r#9", url: "https://github.com/o/r/issues/9" }, issue: "https://github.com/o/r/issues/9", run: null, trace: null },
		"no task": { task: null, issue: null, run: null, trace: null },
	});
	env.LINEAR_CLIENT_ID = "c";
	assert.deepEqual((await get())[0]?.links.task, { label: "JOP-9", url: null });
	// Without Connect Linear, the row with no repository isn't the session's (behavior 3).
	clearVisibleCache();
	assert.deepEqual((await get(cookie)).map((r) => r.message), ["linear", "github"]);
});

test("GET /api/activity answers a malformed filter with 400, and needs a session", async () => {
	const { env, fetchImpl } = world();
	const bad = await handleApi(req("/api/activity?issue=nine"), env, fetchImpl, auth);
	assert.equal(bad.status, 400);
	assert.match((await bad.json<{ error: string }>()).error, /activity query/);
	const out = await handleApi(new Request("https://console.example.com/api/activity"), env, fetchImpl, auth);
	assert.equal(out.status, 401);
});

test("GET /api/activity/schema is the table manifest", async () => {
	const { env, fetchImpl } = world();
	const m = await (await handleApi(req("/api/activity/schema"), env, fetchImpl, auth)).json<{ primaryKey: string; capabilities: { facets: boolean } }>();
	assert.equal(m.primaryKey, "id");
	assert.equal(m.capabilities.facets, true);
});

test("a console action writes console.action and dispatch.sent with the task's IDs, never the reply", async () => {
	const { env, fetchImpl, dispatches } = world();
	assert.equal((await handleApi(req("/api/repos/o/r/tasks/9/reply", "POST", { text: "SECRET REPLY" }), env, fetchImpl, auth)).status, 200);
	assert.equal(dispatches.length, 1);
	// A refusal is logged too: #9 isn't failed, so retry is refused.
	assert.equal((await handleApi(req("/api/repos/o/r/tasks/9/retry", "POST"), env, fetchImpl, auth)).status, 409);
	const rows = env.DB.raw
		.prepare("SELECT kind, outcome, source, repo, issue, integration, external_ref, message, data FROM activity WHERE kind IN ('console.action', 'dispatch.sent') ORDER BY id")
		.all();
	assert.deepEqual(rows.map((r) => `${r.kind}:${r.outcome}`), ["dispatch.sent:ok", "console.action:ok", "console.action:blocked"]);
	for (const r of rows) {
		assert.equal(r.repo, "o/r");
		assert.equal(r.issue, 9);
		assert.equal(r.integration, "linear");
		assert.equal(r.external_ref, "JOP-9");
	}
	assert.deepEqual(JSON.parse(String(rows[2]?.data)), { action: "retry", status: 409, reason: "#9 has no failed stage to retry." });
	assert.ok(!JSON.stringify(rows).includes("SECRET REPLY"));
});
