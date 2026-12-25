import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { beforeEach, test } from "node:test";
import type { TestContext } from "node:test";
import type { TaskState } from "../../runner/schemas/state.ts";
import { writeState } from "../../runner/state.ts";
import { clearCache, handleApi } from "./api.ts";
import { consoleCookie } from "./console-session.ts";
import { systemAccess } from "./data/access.ts";
import { originOf, saveOrigin } from "./data/origins.ts";
import { clearVisibleCache } from "./data/user-access.ts";
import relay from "./index.ts";
import { saveWorkspace } from "./integrations/linear/config.ts";
import { d1, fakeAuth, fakeCtx, fakeOidc, mockFetch, sentJson } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import type { StepTaskView, TaskDetail, TaskView } from "./types/api.ts";
import type { StepsCreated } from "./types/steps.ts";

beforeEach(() => {
	clearCache();
	clearVisibleCache();
});

const SYSTEM = systemAccess("test");
const HOST = "https://console.example.com";
const PARENT = 7;
const { token, jwks } = fakeOidc(HOST);
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SPEC = "specs/x.md";
const STEPS = [{ title: "Add the seams", description: "Ships A." }, { title: "Use them", description: "Ships B." }, { title: "Tidy up" }];

interface Issue {
	number: number;
	title: string;
	body: string;
	state: "OPEN" | "CLOSED";
	comments: string[];
	/** Pull requests that close it. */
	pulls: { number: number; url: string; merged: boolean; repository: { nameWithOwner: string } }[];
}
interface Payload {
	kind: string;
	via: string | null;
	origin: { integration: string; issue: number; ref: string; session: string | null };
	item: { label: string; url: string; title: string; description: string } | null;
}
interface Input extends Record<string, unknown> {
	content?: { type: string; body: string };
}

/** GitHub and Linear in memory, and a task on o/r#7 whose spec was approved. */
async function world(t: TestContext) {
	const env: TestEnv = {
		DB: d1(),
		TOKEN_ENCRYPTION_KEY: "k",
		LINEAR_CLIENT_ID: "lid",
		LINEAR_AGENT_WEBHOOK_SECRET: "whsec",
		GITHUB_APP_ID: "1",
		GITHUB_APP_PRIVATE_KEY: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	};
	await saveWorkspace(env, "org1", "app-user", { access_token: "lin" });
	env.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r'); INSERT INTO links VALUES ('org1', 'team1', '', 'o/r')");
	const state: TaskState = { v: 1, issue: PARENT, stage: "end", status: "done", request: "Requested by ada in Linear:\n\nx", outputs: {}, history: [] };
	const issue = (number: number, title: string, body = ""): Issue => ({ number, title, body, state: "OPEN", comments: [], pulls: [] });
	const issues: Issue[] = [{ ...issue(PARENT, "The parent"), comments: [writeState(state)] }];
	const dispatches: Payload[] = [];
	const linked: { parent: number; id: number }[] = [];
	const linear: { query: string; i: Input }[] = [];
	const runs: Record<string, unknown>[] = [];
	const fail = { dispatch: false, issue: 0, subIssue: false, linear: 0 };
	const view = (i: Issue) => ({ ...i, url: `https://github.com/o/r/issues/${i.number}`, html_url: `https://github.com/o/r/issues/${i.number}`, id: 9000 + i.number });
	const github = async (url: string, init: RequestInit = {}): Promise<Response> => {
		const path = url.replace("https://api.github.com", "");
		const posted = init.method === "POST";
		if (url.includes("/.well-known/jwks")) return Response.json(jwks);
		if (path.includes("/access_tokens")) return Response.json({ token: "ghs" }, { status: 201 });
		if (path === "/repos/o/r") return Response.json({ permissions: { push: true } });
		if (path === "/graphql") {
			const query = sentJson<{ query: string }>(init).query;
			const nodes = (i: Issue) => ({ state: i.state, comments: { nodes: i.comments.map((body, n) => ({ databaseId: n + 1, body })) }, closedByPullRequestsReferences: { nodes: i.pulls } });
			if (query.includes("closedByPullRequestsReferences"))
				return Response.json({ data: { repository: Object.fromEntries([...query.matchAll(/i(\d+):issue/g)].map((m) => {
					const one = issues.find((i) => i.number === Number(m[1]));
					return [`i${m[1]}`, one ? nodes(one) : null];
				})) } });
			return Response.json({ data: { repository: { issues: { nodes: issues.map((i) => ({ ...view(i), ...nodes(i), createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" })) } } } });
		}
		if (path.includes("/actions/runs")) return Response.json({ workflow_runs: runs });
		if (path === "/repos/o/r/issues" && posted) {
			if (fail.issue && issues.length === fail.issue) return Response.json({ message: "no" }, { status: 500 });
			const sent = sentJson<{ title: string; body: string }>(init);
			const made = issue(19 + issues.length, sent.title, sent.body);
			issues.push(made);
			return Response.json(view(made), { status: 201 });
		}
		const sub = /issues\/(\d+)\/sub_issues$/.exec(path);
		if (sub) {
			if (fail.subIssue) return Response.json({ message: "no" }, { status: 422 });
			linked.push({ parent: Number(sub[1]), id: sentJson<{ sub_issue_id: number }>(init).sub_issue_id });
			return Response.json({ id: 1, number: 1, html_url: "https://github.com/o/r/issues/1" }, { status: 201 });
		}
		const one = issues.find((i) => path === `/repos/o/r/issues/${i.number}`);
		if (one) return Response.json(view(one));
		if (path.endsWith("/dispatches")) {
			if (fail.dispatch) return Response.json({ message: "no" }, { status: 403 });
			dispatches.push(sentJson<{ client_payload: Payload }>(init).client_payload);
			return new Response(null, { status: 204 });
		}
		return Response.json({ message: "Not Found" }, { status: 404 });
	};
	const upstream = async (url: string, init: RequestInit = {}): Promise<Response> => {
		if (url !== "https://api.linear.app/graphql") return github(url, init);
		const { query, variables } = sentJson<{ query: string; variables: { i?: Input } }>(init);
		linear.push({ query, i: variables.i ?? {} });
		if (query.includes("issueCreate")) {
			const n = linear.filter((c) => c.query.includes("issueCreate")).length;
			if (fail.linear && n === fail.linear) return Response.json({ errors: [{ message: "down" }] });
			return Response.json({ data: { issueCreate: { issue: { id: `sub${n}`, identifier: `JOP-${40 + n}`, url: `https://linear.app/x/issue/JOP-${40 + n}` } } } });
		}
		if (query.includes("identifier") && query.includes("issue(id")) return Response.json({ data: { issue: { id: "lin-parent", identifier: "JOP-37", url: "https://linear.app/x/issue/JOP-37", team: { id: "team1" }, project: null } } });
		if (query.includes("team{id}")) return Response.json({ data: { issue: { team: { id: "team1" }, project: null } } });
		if (query.includes("team{states")) return Response.json({ data: { issue: { state: { type: "started" }, team: { states: { nodes: [] } } } } });
		return Response.json({ data: { ok: true } });
	};
	mockFetch(t, upstream);
	const runner = async (route: string, body: unknown, over: Record<string, unknown> = {}) => {
		const ctx = fakeCtx();
		const r = await relay.fetch(new Request(`${HOST}/runner/${route}`, { method: "POST", headers: { authorization: `Bearer ${token(over)}` }, body: JSON.stringify(body) }), env, ctx);
		await ctx.settled();
		return r;
	};
	const create = async (steps: unknown = STEPS, spec: string = SPEC) => {
		const r = await runner("steps", { issue: PARENT, spec, steps });
		assert.equal(r.status, 200, await r.clone().text());
		return r.json<StepsCreated>();
	};
	const cookie = (await consoleCookie(env, { login: "james", id: 1, token: "u" })).split(";")[0] ?? "";
	const api = async (method: string, path: string, headers: Record<string, string> = {}) => {
		const ctx = fakeCtx();
		const r = await handleApi(new Request(`${HOST}/api/repos/o/r${path}`, { method, headers: { cookie, ...headers } }), env, upstream, fakeAuth(), ctx);
		await ctx.settled();
		return r;
	};
	const start = (step: number, headers: Record<string, string> = {}) => api("POST", `/tasks/${PARENT}/steps/${step}/start`, headers);
	const delivery = async (): Promise<StepTaskView[]> => {
		clearCache();
		return (await (await api("GET", `/tasks/${PARENT}`)).json<TaskDetail>()).delivery;
	};
	const listed = async (): Promise<TaskView[]> => {
		clearCache();
		return (await (await api("GET", "/tasks")).json<{ tasks: TaskView[] }>()).tasks;
	};
	const merge = (number: number, repo = "O/R", merged = true) => issues.find((i) => i.number === number)?.pulls.push({ number: 90, url: "https://github.com/o/r/pull/90", merged, repository: { nameWithOwner: repo } });
	const from = (o: { integration: string; ref: string }) => saveOrigin(SYSTEM, env.DB, { ...o, repo: "o/r", issue: PARENT, session: null, thread: null, account: o.integration === "linear" ? "org1" : null });
	const rows = () => env.DB.raw.prepare("SELECT step, issue, title, external_ref, spec FROM step_tasks ORDER BY step").all().map((r) => ({ ...r }));
	return { env, issues, dispatches, linked, linear, runs, fail, runner, create, api, start, delivery, listed, merge, from, rows };
}
const error = async (r: Response) => (await r.json<{ error: string }>()).error;
const creates = (w: Awaited<ReturnType<typeof world>>) => w.linear.filter((c) => c.query.includes("issueCreate"));

// ---------- creating them ----------

test("steps of a console task get tracking issues and rows, and no mirror", async (t) => {
	const w = await world(t);
	await w.from({ integration: "console", ref: "o/r#7" });
	const made = await w.create();
	const url = (n: number) => `https://github.com/o/r/issues/${n}`;
	assert.deepEqual(made, {
		steps: [
			{ step: 1, title: "Add the seams", identifier: "#20", url: url(20), issue: 20 },
			{ step: 2, title: "Use them", identifier: "#21", url: url(21), issue: 21 },
			{ step: 3, title: "Tidy up", identifier: "#22", url: url(22), issue: 22 },
		],
		console: `${HOST}/r/o/r/tasks/7`,
	});
	assert.equal(w.issues[1]?.body, "Step 1 of 3 of #7.\n\nThe spec is approved: `specs/x.md`. Implement only this step, in its own pull request. It needs no new spec.\n\nShips A.");
	assert.deepEqual(w.rows()[1], { step: 2, issue: 21, title: "Use them", external_ref: null, spec: SPEC });
	assert.deepEqual([w.linked, w.linear, w.dispatches], [[], [], []], "nothing is mirrored or started");
});

test("steps of a task from a GitHub issue become its sub-issues, and no other origin", async (t) => {
	const w = await world(t);
	const made = await w.create();
	assert.deepEqual(w.linked, [20, 21, 22].map((n) => ({ parent: PARENT, id: 9000 + n })));
	assert.equal(made.mirror_error, undefined);
	assert.deepEqual(w.rows().map((r) => r["external_ref"]), ["20", "21", "22"]);
	assert.equal(await originOf(SYSTEM, w.env.DB, "o/r", 20), null, "a GitHub task has no origin row");
	assert.equal(w.linear.length, 0);
});

test("steps of a Linear task become sub-issues with the tracking issue attached, each blocked by the one before", async (t) => {
	const w = await world(t);
	await w.from({ integration: "linear", ref: "lin-parent" });
	const made = await w.create();
	assert.deepEqual(made.steps.map((s) => [s.identifier, s.issue]), [["JOP-41", 20], ["JOP-42", 21], ["JOP-43", 22]]);
	assert.deepEqual(w.linear.filter((c) => c.query.includes("attachmentCreate")).map((c) => [c.i["issueId"], c.i["url"]]), [20, 21, 22].map((n, i) => [`sub${i + 1}`, `https://github.com/o/r/issues/${n}`]));
	assert.deepEqual(w.linear.filter((c) => c.query.includes("issueRelationCreate")).map((c) => [c.i["issueId"], c.i["relatedIssueId"]]), [["sub1", "sub2"], ["sub2", "sub3"]]);
	assert.deepEqual(await originOf(SYSTEM, w.env.DB, "o/r", 21), { integration: "linear", repo: "o/r", issue: 21, ref: "sub2", session: null, thread: null, account: "org1", url: "https://linear.app/x/issue/JOP-42" });
	assert.deepEqual(w.linked, [], "not on GitHub");
});

test("asking again makes only what is missing, and another spec's steps come after", async (t) => {
	const w = await world(t);
	w.fail.issue = 3; // the third step's issue
	assert.equal((await w.runner("steps", { issue: PARENT, spec: SPEC, steps: STEPS })).status, 502);
	assert.equal(w.rows().length, 2);
	w.fail.issue = 0;
	assert.deepEqual((await w.create()).steps.map((s) => s.issue), [20, 21, 22]);
	assert.deepEqual((await w.create()).steps.map((s) => s.issue), [20, 21, 22]);
	assert.equal(w.issues.length, 4);
	assert.equal(w.linked.length, 3, "each is linked once");
	assert.deepEqual((await w.create([{ title: "More" }], "specs/y.md")).steps, [{ step: 1, title: "More", identifier: "#23", url: "https://github.com/o/r/issues/23", issue: 23 }]);
	assert.deepEqual(w.rows().map((r) => [r["step"], r["spec"]]), [[1, SPEC], [2, SPEC], [3, SPEC], [4, "specs/y.md"]]);
});

test("a mirror that fails is told, keeps the steps and what was mirrored, and is finished on a retry", async (t) => {
	const w = await world(t);
	await w.from({ integration: "linear", ref: "lin-parent" });
	w.fail.linear = 2;
	const made = await w.create();
	assert.match(made.mirror_error ?? "", /^Linear: /);
	assert.deepEqual(made.steps.map((s) => s.identifier), ["JOP-41", "#21", "#22"]);
	w.fail.linear = 0;
	const again = await w.create();
	assert.equal(again.mirror_error, undefined);
	assert.equal(creates(w).length, 4, "the first isn't created again");
	assert.equal(w.issues.length, 4);
	const before = w.linear.filter((c) => c.query.includes("issueRelationCreate"));
	assert.equal(before[0]?.i["issueId"], "sub1", "still blocked by the one before");
	const gh = await world(t);
	gh.fail.subIssue = true;
	assert.match((await gh.create()).mirror_error ?? "", /^GitHub: /);
	assert.equal(gh.rows().length, 3);
});

test("bad bodies, a missing token and another repository create nothing", async (t) => {
	const w = await world(t);
	for (const body of [{}, { issue: 0, steps: STEPS }, { issue: 7, steps: [] }, { issue: 7, steps: [{ title: "" }] }]) assert.equal((await w.runner("steps", body)).status, 400, JSON.stringify(body));
	assert.equal((await relay.fetch(new Request(`${HOST}/runner/steps`, { method: "POST", body: "{}" }), w.env)).status, 401);
	assert.equal((await w.runner("steps", { issue: 7, steps: STEPS }, { repository: "o/ghost" })).status, 404);
	assert.deepEqual([w.issues.length, w.rows().length], [1, 0]);
});

// ---------- starting them ----------

test("the first step can start; the next one only once the one before has merged, in the API too", async (t) => {
	const w = await world(t);
	await w.create();
	assert.deepEqual((await w.delivery()).map((s) => [s.step, s.issue, s.startable, s.blocked]), [
		[1, 20, true, null],
		[2, 21, false, "Starts once step 1's pull request has merged."],
		[3, 22, false, "Starts once step 2's pull request has merged."],
	]);
	assert.deepEqual((await w.listed()).map((x) => x.issue), [PARENT], "steps that haven't started aren't tasks yet");
	let r = await w.start(2);
	assert.equal(r.status, 409);
	assert.match(await error(r), /step 1's pull request has merged/);
	w.merge(20, "o/r", false); // open
	w.merge(20, "someone/fork");
	assert.equal((await w.start(2)).status, 409, "an open one, or another repository's, isn't enough");
	assert.equal(w.dispatches.length, 0);
	w.merge(20);
	assert.deepEqual((await w.delivery()).map((s) => [s.step, s.startable, s.pr?.merged ?? false]), [[1, false, true], [2, true, false], [3, false, false]]);
	r = await w.start(2);
	assert.deepEqual(await r.json(), { ok: true, issue: 21 });
	assert.equal(w.dispatches.length, 1);
	assert.equal(w.dispatches[0]?.origin.issue, 21);
});

test("a started step is a task of its own, and doesn't start twice", async (t) => {
	const w = await world(t);
	await w.create();
	const both = await Promise.all([w.start(1), w.start(1)]);
	assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
	const again = await w.start(1);
	assert.equal(again.status, 409);
	assert.match(await error(again), /already started/);
	assert.equal(w.dispatches.length, 1);
	const task = (await w.listed()).find((x) => x.issue === 20);
	assert.equal(task?.status, "running");
	assert.equal((await w.delivery())[0]?.status, "running");
});

test("a step already running in its origin isn't started again", async (t) => {
	const w = await world(t);
	await w.create();
	w.runs.push({ id: 1, status: "in_progress", conclusion: null, name: "factory #20 issues", event: "issues", html_url: "https://github.com/o/r/actions/runs/1", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" });
	assert.equal((await w.start(1)).status, 409);
	assert.equal(w.dispatches.length, 0);
});

test("a start whose run can't be dispatched can be tried again", async (t) => {
	const w = await world(t);
	await w.create();
	w.fail.dispatch = true;
	assert.ok((await w.start(1)).status >= 400);
	assert.equal((await w.delivery())[0]?.startable, true);
	w.fail.dispatch = false;
	assert.equal((await w.start(1)).status, 200);
});

test("unknown steps, a closed step and another site start nothing", async (t) => {
	const w = await world(t);
	await w.create();
	assert.equal((await w.start(9)).status, 404);
	assert.equal((await w.api("POST", "/tasks/8/steps/1/start")).status, 404);
	assert.equal((await w.api("POST", "/tasks/7/steps/x/start")).status, 400);
	assert.equal((await w.start(1, { "sec-fetch-site": "cross-site", origin: "https://evil.example" })).status, 403);
	const first = w.issues.find((i) => i.number === 20);
	if (first) first.state = "CLOSED";
	assert.match(await error(await w.start(1)), /closed/);
	assert.equal(w.dispatches.length, 0);
});

test("a step's origin is its mirror, else where its parent talks", async (t) => {
	const linear = await world(t);
	await linear.from({ integration: "linear", ref: "lin-parent" });
	await linear.create();
	await linear.start(1);
	const [a] = linear.dispatches;
	assert.deepEqual([a?.kind, a?.via, a?.origin.integration, a?.origin.ref, a?.item?.label, a?.item?.url], ["requested", "console", "linear", "sub1", "JOP-41", "https://linear.app/x/issue/JOP-41"]);
	assert.match(a?.item?.description ?? "", /Implement only this step/);

	const github = await world(t);
	await github.create();
	await github.start(1);
	assert.deepEqual([github.dispatches[0]?.origin.integration, github.dispatches[0]?.origin.ref, github.dispatches[0]?.item?.label], ["github", "20", "#20"]);

	const own = await world(t);
	await own.from({ integration: "console", ref: "o/r#7" });
	await own.create();
	await own.start(1);
	assert.deepEqual([own.dispatches[0]?.origin.integration, own.dispatches[0]?.via], ["console", null]);
	assert.equal((await originOf(SYSTEM, own.env.DB, "o/r", 20))?.integration, "console");
});

test("a step delegated in Linear uses its own tracking issue, and then can't start in the console", async (t) => {
	const w = await world(t);
	await w.from({ integration: "linear", ref: "lin-parent" });
	await w.create();
	const body = JSON.stringify({
		type: "AgentSessionEvent", action: "created", organizationId: "org1", webhookTimestamp: Date.now(),
		agentSession: { id: "sess1", issue: { id: "sub1", identifier: "JOP-41", title: "Add the seams", url: "https://linear.app/x/issue/JOP-41", description: "D" }, creator: { id: "u1", name: "Ann" } },
	});
	const ctx = fakeCtx();
	await relay.fetch(new Request(`${HOST}/linear-agent`, { method: "POST", headers: { "linear-signature": createHmac("sha256", "whsec").update(body).digest("hex"), "linear-delivery": "d1" }, body }), w.env, ctx);
	await ctx.settled();
	assert.equal(w.issues.length, 4, "no second tracking issue");
	assert.deepEqual([w.dispatches[0]?.origin.issue, w.dispatches[0]?.origin.session], [20, "sess1"]);
	assert.equal((await w.start(1)).status, 409);
	assert.equal(w.dispatches.length, 1);
});

test("a Linear step started in the console posts its messages as comments on its sub-issue", async (t) => {
	const w = await world(t);
	await w.from({ integration: "linear", ref: "lin-parent" });
	await w.create();
	await w.start(1);
	w.linear.length = 0;
	// It has no agent session, so the runner sends a message instead of an activity.
	assert.equal((await w.runner("message", { integration: "linear", issue: 20, text: "Which?" })).status, 200);
	assert.match(w.linear[0]?.query ?? "", /commentCreate/);
	assert.deepEqual(w.linear[0]?.i, { issueId: "sub1", body: "Which?" });
});
