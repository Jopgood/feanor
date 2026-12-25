import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { TestContext } from "node:test";
import { clearCache, handleApi } from "./api.ts";
import { consoleCookie, consoleCookieWithOrg, readConsoleSession } from "./console-session.ts";
import { clearVisibleCache } from "./data/user-access.ts";
import { saveWorkspace } from "./integrations/linear/config.ts";
import { clearManageCache } from "./projects.ts";
import { d1, fakeAuth, header, mockFetch, workersFetch } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import type { ConnectionsView, IntegrationView } from "./types/connections.ts";

beforeEach(() => {
	clearCache();
	clearVisibleCache();
	clearManageCache();
});

const TEAMS = { data: { teams: { nodes: [
	{ id: "t1", name: "Jop", key: "JOP", projects: { nodes: [{ id: "p1", name: "Feanor" }] } },
	{ id: "t2", name: "Other", key: "OTH", projects: { nodes: [] } },
] } } };

/** A relay with two workspaces, and a user connected to org1 who manages o/r and can only push to o/push. */
async function world(t: TestContext, linear: (query: string) => Response = (q) => Response.json(q.includes("teams") ? TEAMS : { data: { organization: { id: "org1", name: "Jopgood" } } })) {
	const env: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: "k", LINEAR_CLIENT_ID: "lid" };
	await saveWorkspace(env, "org1", null, { access_token: "lin1" });
	await saveWorkspace(env, "org2", null, { access_token: "lin2" });
	env.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r'), (9, 'o/push')");
	mockFetch(t, (url, init) => {
		const path = url.replace("https://api.github.com", "");
		if (url === "https://api.linear.app/graphql") {
			assert.equal(header(init, "Authorization"), "Bearer lin1", "only the user's own workspace is asked");
			return linear(String(init.body));
		}
		if (path.startsWith("/user/installations?")) return Response.json({ installations: [{ id: 9, account: { login: "o", type: "Organization" } }] });
		if (path === "/repos/o/r") return Response.json({ permissions: { admin: true, push: true } });
		if (path === "/repos/o/push") return Response.json({ permissions: { admin: false, push: true } });
		return Response.json({ message: "Not Found" }, { status: 404 });
	});
	const plain = (await consoleCookie(env, { login: "me", id: 1, token: "user-token" })).split(";")[0] ?? "";
	const session = readConsoleSession(env, new Request("https://w.example", { headers: { cookie: plain } }));
	assert.ok(session);
	const linked = consoleCookieWithOrg(env, session, "org1").split(";")[0] ?? "";
	const api = (method: string, path: string, body?: unknown, { cookie = linked, headers = {} }: { cookie?: string; headers?: Record<string, string> } = {}) =>
		handleApi(new Request(`https://w.example/api${path}`, { method, headers: { cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env, workersFetch, fakeAuth());
	const routes = () => env.DB.raw.prepare("SELECT connection_id, scope, repo FROM routes ORDER BY 1, 2").all().map((r) => `${r["connection_id"]} ${r["scope"]} ${r["repo"]}`);
	return { env, api, plain, routes };
}
const AT = "/repos/o/r/connections";
const linear = (scope: string, over: object = {}) => ({ integration: "linear", account: "org1", scope, ...over });
const integrations = async (r: Response) => Object.fromEntries((await r.json<{ integrations: IntegrationView[] }>()).integrations.map((i) => [i.name, i]));

test("GET /api/integrations lists what is registered, with the user's own accounts and their scopes", async (t) => {
	const w = await world(t);
	const by = await integrations(await w.api("GET", "/integrations"));
	assert.equal(by["linear"]?.recommended, true);
	assert.equal(by["linear"]?.connectable, true);
	assert.deepEqual([by["linear"]?.install, by["linear"]?.identify], ["/install/linear", "/console/auth/linear"]);
	assert.deepEqual(by["linear"]?.accounts, [{
		account: "org1", name: "Jopgood", error: null,
		scopes: [
			{ id: "t1", name: "Jop", key: "JOP", children: [{ id: "t1/p1", name: "Feanor", children: [] }] },
			{ id: "t2", name: "Other", key: "OTH", children: [] },
		],
	}]);
	assert.deepEqual([by["console"]?.connectable, by["console"]?.can.start], [false, true]);
	assert.deepEqual((await integrations(await w.api("GET", "/integrations", undefined, { cookie: w.plain })))["linear"]?.accounts, [], "without Connect Linear");
	delete w.env.LINEAR_CLIENT_ID;
	assert.equal((await integrations(await w.api("GET", "/integrations")))["linear"], undefined);
});

test("an account that can't be read says so, and the page still answers", async (t) => {
	const w = await world(t, () => new Response("no", { status: 500 }));
	const r = await w.api("GET", "/integrations");
	assert.equal(r.status, 200);
	const account = (await integrations(r))["linear"]?.accounts[0];
	assert.equal(account?.name, null);
	assert.match(account?.error ?? "", /Couldn't read what Linear can connect/);
});

test("connect, change and disconnect one scope", async (t) => {
	const w = await world(t);
	let r = await w.api("PUT", AT, linear("t1"));
	assert.equal(r.status, 200);
	assert.deepEqual(await r.json(), { connections: [{ integration: "linear", account: "org1", scope: "t1", input: true, outputEvents: [] }], others: {}, moved: null });
	r = await w.api("PUT", AT, linear("t1/p1", { replaces: "t1" }));
	assert.deepEqual(w.routes(), ["linear:org1 t1/p1 o/r"]);
	assert.equal((await w.api("PUT", AT, linear("t2"))).status, 200);
	const read = await (await w.api("GET", AT)).json<ConnectionsView>();
	assert.equal(read.manage, true);
	assert.deepEqual(read.connections.map((c) => c.scope).sort(), ["t1/p1", "t2"]);
	r = await w.api("DELETE", `${AT}?integration=linear&account=org1&scope=t2`);
	assert.deepEqual(await r.json(), { deleted: 1, others: {} });
	assert.deepEqual(w.routes(), ["linear:org1 t1/p1 o/r"]);
	assert.equal((await w.api("DELETE", `${AT}?integration=linear&account=org1&scope=t2`)).status, 404, "already gone");
});

test("a scope connected to another repository moves only when confirmed", async (t) => {
	const w = await world(t);
	w.env.DB.raw.exec("INSERT INTO links VALUES ('org1', 't1', '', 'o/push')");
	const r = await w.api("PUT", AT, linear("t1"));
	assert.equal(r.status, 409);
	assert.equal((await r.json<{ linkedTo: string }>()).linkedTo, "o/push");
	assert.deepEqual(w.routes(), ["linear:org1 t1 o/push"]);
	assert.equal((await (await w.api("PUT", AT, linear("t1", { confirm: true }))).json<{ moved: string }>()).moved, "o/push");
	assert.deepEqual(w.routes(), ["linear:org1 t1 o/r"]);
});

test("another workspace's connections are only counted, and are never changed", async (t) => {
	const w = await world(t);
	w.env.DB.raw.exec("INSERT INTO links VALUES ('org2', 't9', '', 'o/r')");
	assert.deepEqual(await (await w.api("GET", AT)).json(), { manage: true, connections: [], others: { linear: 1 } });
	assert.equal((await w.api("PUT", AT, { integration: "linear", account: "org2", scope: "t9" })).status, 409);
	assert.equal((await w.api("DELETE", `${AT}?integration=linear&account=org2&scope=t9`)).status, 404);
	await w.api("PUT", AT, linear("t1"));
	assert.deepEqual(await (await w.api("DELETE", AT)).json(), { deleted: 1, others: { linear: 1 } }, "disconnecting everything is everything of the user's");
	assert.deepEqual(w.routes(), ["linear:org2 t9 o/r"]);
});

test("bad bodies, unknown names, other sites and people who can't manage the repository change nothing", async (t) => {
	const w = await world(t);
	assert.equal((await w.api("PUT", AT, linear("nope"))).status, 400);
	for (const body of [{ ...linear("t1"), integration: "github" }, { ...linear("t1"), integration: "slack" }, {}, { integration: 1 }]) assert.equal((await w.api("PUT", AT, body)).status, 400, JSON.stringify(body));
	assert.equal((await w.api("DELETE", `${AT}?team=t1`)).status, 400, "a filter it doesn't know isn't read as every connection");
	assert.equal((await w.api("PUT", AT, linear("t1"), { headers: { origin: "https://evil.example" } })).status, 403);
	assert.equal((await w.api("PUT", AT, linear("t1"), { cookie: w.plain })).status, 409);
	assert.equal((await w.api("PUT", "/repos/o/push/connections", linear("t1"))).status, 404);
	assert.equal((await w.api("DELETE", "/repos/o/push/connections")).status, 404);
	assert.equal((await w.api("PUT", "/repos/o/none/connections", linear("t1"))).status, 404);
	assert.deepEqual(w.routes(), []);
	// Someone who can push but not manage reads them.
	assert.equal((await (await w.api("GET", "/repos/o/push/connections")).json<ConnectionsView>()).manage, false);
	assert.equal((await w.api("GET", "/linear/teams")).status, 404, "the old routes are gone");
});
