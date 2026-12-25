import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { TestContext } from "node:test";
import { clearCache, handleApi } from "./api.ts";
import { consoleCookie, consoleCookieWithOrg, readConsoleSession } from "./console-session.ts";
import { systemAccess } from "./data/access.ts";
import { saveWorkspace } from "./integrations/linear/config.ts";
import { putConnection, repoForScope, saveRoute } from "./data/connections.ts";
import { saveOrigin } from "./data/origins.ts";
import { clearVisibleCache } from "./data/user-access.ts";
import relay from "./index.ts";
import { addIntegration } from "./integrations/index.ts";
import { log } from "./log.ts";
import { clearManageCache } from "./projects.ts";
import { d1, fakeAuth, fakeCtx, fakeOidc, mockFetch, workersFetch } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import { OUTPUT_EVENTS } from "./types/integration.ts";
import type { Integration, OutputEvent, OutputKind } from "./types/integration.ts";
import { runWatchdog } from "./watchdog.ts";

const SYSTEM = systemAccess("test");
const HOST = "https://console.example.com";
const { token, jwks } = fakeOidc(HOST);

/** A stand-in for Slack: it is told events, and can start nothing. */
const told: { scope: string; event: OutputEvent }[] = [];
let down = false;
const chat: Integration = {
	name: "chat",
	displayName: "Chat",
	can: { start: false, converse: false, output: true, steps: false, attachments: false, reread: false },
	scopes: async () => [{ id: "c1", name: "general", children: [] }, { id: "c2", name: "builds", children: [] }],
	post: async () => assert.fail("an output never gets a task's messages"),
	async announce(_env, _connection, scope, event) {
		if (down) throw new Error("down");
		told.push({ scope, event });
	},
	describe: () => null,
	notify: async () => {},
};
let remove = () => {};
beforeEach(() => {
	clearCache();
	clearVisibleCache();
	clearManageCache();
	told.length = 0;
	down = false;
	remove = addIntegration(chat);
});
afterEach(() => remove());

const at = (integration: string, account = "org1") => ({ integration, account });

async function world(t: TestContext) {
	const env: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: "k", LINEAR_CLIENT_ID: "lid" };
	env.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r'), (9, 'o/other')");
	await saveWorkspace(env, "org1", null, { access_token: "lin" });
	await putConnection(env.DB, { ...at("chat"), secretEnc: "s", refreshEnc: null, botUserId: null, expiresAt: null });
	mockFetch(t, (url) => {
		const path = url.replace("https://api.github.com", "");
		if (url.includes("/.well-known/jwks")) return Response.json(jwks);
		if (path.startsWith("/user/installations?")) return Response.json({ installations: [{ id: 9, account: { login: "o", type: "Organization" } }] });
		if (path === "/repos/o/r" || path === "/repos/o/other") return Response.json({ permissions: { admin: true, push: true } });
		return Response.json({ message: "Not Found" }, { status: 404 });
	});
	const plain = (await consoleCookie(env, { login: "me", id: 1, token: "u" })).split(";")[0] ?? "";
	const session = readConsoleSession(env, new Request(HOST, { headers: { cookie: plain } }));
	assert.ok(session);
	const cookie = consoleCookieWithOrg(env, session, "org1").split(";")[0] ?? "";
	const connect = (body: object, repo = "o/r") => handleApi(new Request(`${HOST}/api/repos/${repo}/connections`, { method: "PUT", headers: { cookie }, body: JSON.stringify({ account: "org1", ...body }) }), env, workersFetch, fakeAuth());
	const event = async (body: unknown, repository = "o/r") => {
		const ctx = fakeCtx();
		const r = await relay.fetch(new Request(`${HOST}/runner/event`, { method: "POST", headers: { authorization: `Bearer ${token({ repository })}` }, body: JSON.stringify(body) }), env, ctx);
		await ctx.settled();
		return r;
	};
	const output = (scope: string, outputEvents: OutputKind[], repo = "o/r") => saveRoute(SYSTEM, env.DB, at("chat"), scope, repo, { input: false, outputEvents, console: HOST });
	const rows = (sql: string) => env.DB.raw.prepare(sql).all().map((r) => ({ ...r }));
	return { env, connect, event, output, rows };
}
const error = async (r: Response) => (await r.json<{ error: string }>()).error;

test("a connection is told exactly the events it chose, about its own repository, with both links", async (t) => {
	const w = await world(t);
	await w.output("c1", ["question", "task_done"]);
	await w.output("c2", ["pull_request_ready"]);
	await w.output("c3", ["question", "task_done", "task_failed", "pull_request_ready"], "o/other");
	const url = "https://linear.app/x/issue/JOP-9/a";
	await saveOrigin(SYSTEM, w.env.DB, { integration: "linear", repo: "o/r", issue: 7, ref: "iss", session: null, thread: null, account: "org1", url });
	const pr = "https://github.com/o/r/pull/3";
	for (const kind of OUTPUT_EVENTS.filter((k) => k !== "watchdog")) assert.equal((await w.event({ issue: 7, kind, pr })).status, 200);
	assert.deepEqual(told.map((x) => [x.scope, x.event.kind]).sort(), [["c1", "question"], ["c1", "task_done"], ["c2", "pull_request_ready"]]);
	assert.deepEqual(told.find((x) => x.scope === "c2")?.event, {
		kind: "pull_request_ready", repo: "o/r", issue: 7, text: "A pull request for o/r #7 is ready for review.",
		url: `${HOST}/r/o/r/tasks/7`, origin: { label: "JOP-9", url }, pullRequest: pr,
	});
});

test("a task from GitHub links to its issue, and a pull request elsewhere is left out", async (t) => {
	const w = await world(t);
	await w.output("c1", ["pull_request_ready"]);
	await w.event({ issue: 7, kind: "pull_request_ready", pr: "https://github.com/evil/x/pull/1" });
	assert.deepEqual([told[0]?.event.origin, told[0]?.event.pullRequest], [{ label: "o/r#7", url: "https://github.com/o/r/issues/7" }, null]);
});

test("a connection that can't be told fails nothing", async (t) => {
	const w = await world(t);
	await w.output("c1", ["task_failed"]);
	down = true;
	assert.equal((await w.event({ issue: 7, kind: "task_failed" })).status, 200);
	const [row] = w.rows("SELECT level, message FROM activity WHERE kind = 'error'");
	assert.deepEqual(row, { level: "warn", message: "Couldn't tell Chat about o/r #7" });
});

test("the runner can't send the watchdog's event, an unknown one, or one for no task", async (t) => {
	const w = await world(t);
	for (const body of [{ issue: 7, kind: "watchdog" }, { issue: 7, kind: "x" }, { kind: "question" }]) assert.equal((await w.event(body)).status, 400);
});

test("the watchdog's flag goes to the connections that chose it", async (t) => {
	const w = await world(t);
	await w.output("c1", ["watchdog"]);
	await w.output("c2", ["question"]);
	const T0 = Date.UTC(2026, 11, 14, 9, 0);
	log(w.env, undefined, { level: "info", outcome: "ok", message: "m", repo: "o/r", issue: 7, source: "console", kind: "dispatch.sent", integration: "console", data: { event_type: "factory-event", event: "retry" } }, T0);
	const pass = async (now: number) => {
		const ctx = fakeCtx();
		await runWatchdog(w.env, SYSTEM, ctx, { now, runConclusion: async () => "failure" });
		await ctx.settled();
	};
	await pass(T0 + 11 * 60_000);
	await pass(T0 + 21 * 60_000);
	assert.deepEqual(told.map((x) => [x.scope, x.event.kind, x.event.url]), [["c1", "watchdog", `${HOST}/r/o/r/tasks/7`]], "told once, with no request to read the address from");
});

test("connecting an output keeps its chosen events, starts no task and isn't in the old links table", async (t) => {
	const w = await world(t);
	const r = await w.connect({ integration: "chat", scope: "c1", input: false, outputEvents: ["watchdog", "question"] });
	assert.equal(r.status, 200, await r.clone().text());
	assert.deepEqual((await r.json<{ connections: object[] }>()).connections, [{ integration: "chat", account: "org1", scope: "c1", input: false, outputEvents: ["question", "watchdog"] }]);
	assert.equal(await repoForScope(SYSTEM, w.env.DB, at("chat"), ["c1"]), null, "not an input");
	assert.deepEqual(w.rows("SELECT input, output_events, console FROM routes"), [{ input: 0, output_events: "question,watchdog", console: HOST }]);
	// Changed to another channel and other events, the first one is told nothing more.
	assert.equal((await w.connect({ integration: "chat", scope: "c2", input: false, outputEvents: ["task_done"], replaces: "c1" })).status, 200);
	assert.deepEqual(w.rows("SELECT scope, output_events FROM routes"), [{ scope: "c2", output_events: "task_done" }]);
});

test("an input turned into an output leaves the old links table", async (t) => {
	const w = await world(t);
	await saveRoute(SYSTEM, w.env.DB, at("linear"), "t1", "o/r");
	assert.equal(w.rows("SELECT * FROM links").length, 1);
	await saveRoute(SYSTEM, w.env.DB, at("linear"), "t1", "o/r", { input: false, outputEvents: ["question"], console: HOST });
	assert.equal(w.rows("SELECT * FROM links").length, 0);
	assert.deepEqual(w.rows("SELECT scope, input, output_events FROM routes"), [{ scope: "t1", input: 0, output_events: "question" }]);
});

test("a connection does only what its integration can, and an output takes no other repository's scope", async (t) => {
	const w = await world(t);
	assert.match(await error(await w.connect({ integration: "chat", scope: "c1", outputEvents: ["question"] })), /can't start from Chat/);
	assert.match(await error(await w.connect({ integration: "chat", scope: "c1", input: false })), /at least one event/);
	assert.match(await error(await w.connect({ integration: "linear", scope: "t1", outputEvents: ["question"] })), /can't be posted to Linear/);
	assert.equal((await w.connect({ integration: "chat", scope: "c1", input: false, outputEvents: ["nope"] })).status, 400);
	await w.output("c1", ["question"], "o/other");
	for (const confirm of [false, true]) {
		const r = await w.connect({ integration: "chat", scope: "c1", input: false, outputEvents: ["question"], confirm });
		assert.equal(r.status, 409);
		assert.match(await error(r), /connected to o\/other\. Disconnect it there first/);
	}
	assert.deepEqual(w.rows("SELECT scope, repo FROM routes"), [{ scope: "c1", repo: "o/other" }]);
});
