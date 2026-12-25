import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { saveWorkspace } from "./integrations/linear/config.ts";
import relay from "./index.ts";
import { verifyOidc } from "./runner.ts";
import { stepIssueDescription } from "./integrations/linear/sub-issues.ts";
import { d1, fakeOidc, header, mockFetch, sentJson } from "./testing.ts";
import type { TestEnv } from "./testing.ts";

/** A GraphQL request the relay sent to Linear. */
interface Gql {
	query: string;
	variables: { i: Record<string, unknown> & { content?: { type?: string }; title?: string } };
}

const ORIGIN = "https://relay.example";
const { privateKey, token, jwks } = fakeOidc(ORIGIN);

async function setup(t: TestContext, reply: (q: Gql) => Response = () => Response.json({ data: { ok: true } })) {
	const env: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: "k", LINEAR_CLIENT_ID: "lid" };
	await saveWorkspace(env, "org1", "app-user", { access_token: "lin_tok" });
	env.DB.raw.exec("INSERT INTO links VALUES ('org1', 'team0', '', 'o/r')");
	env.DB.raw.exec("INSERT INTO sessions VALUES ('lin-issue', 'o/r', 7, 'sess1')");
	const linear: Gql[] = [];
	mockFetch(t, async (url, init) => {
		if (url.includes("/.well-known/jwks")) return Response.json(jwks);
		const q = sentJson<Gql>(init);
		linear.push(q);
		return reply(q);
	});
	return { env, linear };
}

const post = (env: TestEnv, route: string, body: unknown, tok?: string) =>
	relay.fetch(
		new Request(`${ORIGIN}/runner/${route}`, {
			method: "POST",
			headers: tok === undefined ? {} : { authorization: `Bearer ${tok}` },
			body: JSON.stringify(body),
		}),
		env,
	);

test("/runner rejects missing, expired, wrong-audience, forged and wrong-repository tokens", async (t) => {
	const { env, linear } = await setup(t);
	const body = { issue: 7, type: "thought", body: "hi" };
	assert.equal((await post(env, "activity", body)).status, 401);
	assert.equal((await post(env, "activity", body, "junk")).status, 401);
	const past = Math.floor(Date.now() / 1000) - 10;
	assert.equal((await post(env, "activity", body, token({ exp: past }))).status, 401);
	assert.equal((await post(env, "activity", body, token({ aud: "https://evil.example" }))).status, 401);
	assert.equal((await post(env, "activity", body, token({ iss: "https://evil.example" }))).status, 401);
	const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
	assert.equal((await post(env, "activity", body, token({}, other.privateKey))).status, 401);
	// A valid token for another repository finds no session for issue 7.
	assert.equal((await post(env, "activity", body, token({ repository: "o/other" }))).status, 404);
	assert.equal(linear.length, 0);
});

test("/runner accepts only Feanor's factory workflow, for the events it runs on", async (t) => {
	const { env, linear } = await setup(t);
	const body = { issue: 7, type: "thought", body: "hi" };
	const ok = (tok: string) => post(env, "activity", body, tok).then((r) => r.status);
	const FACTORY = "Jopgood/feanor/.github/workflows/factory.yml";
	// The reusable workflow called at a tag, Feanor's own factory-self.yml on main, any event the caller runs on.
	assert.equal(await ok(token()), 200);
	assert.equal(await ok(token({ job_workflow_ref: `${FACTORY}@refs/heads/main`, repository: "o/r" })), 200);
	assert.equal(await ok(token({ job_workflow_ref: `jopgood/FEANOR/.github/workflows/factory.yml@refs/tags/v1.0.0` })), 200);
	for (const event_name of ["issue_comment", "repository_dispatch", "workflow_dispatch"]) assert.equal(await ok(token({ event_name })), 200, event_name);
	assert.equal(linear.length, 6);

	const refused = [
		// Another workflow in the same repository, and an old copied factory.yml.
		{ job_workflow_ref: "o/r/.github/workflows/ci.yml@refs/heads/main" },
		{ job_workflow_ref: "o/r/.github/workflows/factory.yml@refs/heads/main" },
		// Another of Feanor's workflows, a look-alike path or repository, no ref, no claim.
		{ job_workflow_ref: "Jopgood/feanor/.github/workflows/ci.yml@refs/heads/main" },
		{ job_workflow_ref: "Jopgood/feanor/.github/workflows/factory.yml.evil@refs/heads/main" },
		{ job_workflow_ref: "Jopgood/feanor-fork/.github/workflows/factory.yml@refs/heads/main" },
		{ job_workflow_ref: `${FACTORY}@` },
		{ job_workflow_ref: undefined },
		// Feanor's workflow, but called for an event the factory doesn't run on, or none.
		{ event_name: "push" },
		{ event_name: "pull_request_target" },
		{ event_name: undefined },
	];
	for (const over of refused) {
		const r = await post(env, "activity", body, token(over));
		assert.equal(r.status, 403, JSON.stringify(over));
		assert.equal(await r.text(), "only the Feanor factory workflow may call the relay");
	}
	assert.equal(linear.length, 6);
});

test("every /runner route refuses another workflow's token with 403", async (t) => {
	const { env, linear } = await setup(t);
	const other = token({ job_workflow_ref: "o/r/.github/workflows/ci.yml@refs/heads/main" });
	for (const route of ["message", "activity", "state", "steps", "sub-issues", "event", "token", "trace", "budget"])
		assert.equal((await post(env, route, { issue: 7, text: "x", type: "thought", body: "x", stage: "s" }, other)).status, 403, route);
	for (const route of ["attachment?url=https://uploads.linear.app/a/b", "issue?id=lin-issue", "steps?issue=7"]) {
		const r = await relay.fetch(new Request(`${ORIGIN}/runner/${route}`, { headers: { authorization: `Bearer ${other}` } }), env);
		assert.equal(r.status, 403, route);
	}
	assert.equal(linear.length, 0);
});

test("FEANOR_WORKFLOW_REPO names the repository whose factory workflow is trusted", async (t) => {
	const { env } = await setup(t);
	env.FEANOR_WORKFLOW_REPO = "Fork/feanor";
	const body = { issue: 7, type: "thought", body: "hi" };
	assert.equal((await post(env, "activity", body, token())).status, 403);
	assert.equal((await post(env, "activity", body, token({ job_workflow_ref: "fork/feanor/.github/workflows/factory.yml@refs/tags/v1" }))).status, 200);
});

test("a valid token posts to the right agent session", async (t) => {
	const { env, linear } = await setup(t);
	let r = await post(env, "activity", { issue: 7, type: "response", body: "done" }, token({ repository: "O/R" }));
	assert.equal(r.status, 200);
	assert.deepEqual(linear[0]?.variables.i, { agentSessionId: "sess1", content: { type: "response", body: "done" } });

	r = await post(env, "state", { issue: 7, stage: "triage", status: "running" }, token());
	assert.equal(r.status, 200);
	assert.equal(linear[1]?.variables.i.content?.type, "thought");

	r = await post(env, "message", { issue: 7, text: "hello", thread: "c1" }, token());
	assert.equal(r.status, 200);
	assert.deepEqual(linear[2]?.variables.i, { issueId: "lin-issue", body: "hello", parentId: "c1" });
});

test("an elicitation's options post as Linear's select signal", async (t) => {
	const { env, linear } = await setup(t);
	const options = [
		{ label: "Go with the recommendations", value: "go with the recommendations" },
		{ label: "  ", value: "change the first one" },
		{ label: "Duplicate", value: "go with the recommendations" },
		{ label: "Blank", value: " " },
		...["a", "b", "c", "d"].map((v) => ({ label: v, value: v })),
	];
	let r = await post(env, "activity", { issue: 7, type: "elicitation", body: "Which?", options }, token());
	assert.equal(r.status, 200);
	assert.deepEqual(linear[0]?.variables.i, {
		agentSessionId: "sess1",
		content: { type: "elicitation", body: "Which?" },
		signal: "select",
		signalMetadata: {
			options: [
				{ label: "Go with the recommendations", value: "go with the recommendations" },
				{ label: "change the first one", value: "change the first one" },
				{ label: "a", value: "a" },
				{ label: "b", value: "b" },
				{ label: "c", value: "c" },
			],
		},
	});
	// Options on any other activity type, or an empty list, post no signal.
	r = await post(env, "activity", { issue: 7, type: "response", body: "done", options }, token());
	assert.equal(r.status, 200);
	assert.deepEqual(linear[1]?.variables.i, { agentSessionId: "sess1", content: { type: "response", body: "done" } });
	r = await post(env, "activity", { issue: 7, type: "elicitation", body: "Which?", options: [] }, token());
	assert.deepEqual(linear[2]?.variables.i, { agentSessionId: "sess1", content: { type: "elicitation", body: "Which?" } });
	// Malformed options are a bad request.
	r = await post(env, "activity", { issue: 7, type: "elicitation", body: "Which?", options: [{ label: "x" }] }, token());
	assert.equal(r.status, 400);
});

test("a question Linear rejects with options is posted without them", async (t) => {
	const { env, linear } = await setup(t, (q) =>
		q.variables.i.signal ? Response.json({ errors: [{ message: "bad signal" }] }) : Response.json({ data: { ok: true } }),
	);
	const options = [{ label: "Yes", value: "yes" }];
	const r = await post(env, "activity", { issue: 7, type: "elicitation", body: "Which?", options }, token());
	assert.equal(r.status, 200);
	assert.equal(linear.length, 2);
	assert.equal(linear[0]?.variables.i.signal, "select");
	assert.deepEqual(linear[1]?.variables.i, { agentSessionId: "sess1", content: { type: "elicitation", body: "Which?" } });
});

test("/runner validates the payload", async (t) => {
	const { env } = await setup(t);
	assert.equal((await post(env, "activity", { issue: 7, type: "bogus", body: "x" }, token())).status, 400);
	assert.equal((await post(env, "nope", { issue: 7 }, token())).status, 404);
});

test("verifyOidc rejects a token that is not yet valid", async (t) => {
	await setup(t);
	const nbf = Math.floor(Date.now() / 1000) + 3600;
	assert.equal(await verifyOidc(token({ nbf }), ORIGIN), null);
	assert.equal((await verifyOidc(token(), ORIGIN))?.repository, "o/r");
});

const get = (env: TestEnv, url: string, tok?: string) =>
	relay.fetch(
		new Request(`${ORIGIN}/runner/attachment?url=${encodeURIComponent(url)}`, {
			headers: tok === undefined ? {} : { authorization: `Bearer ${tok}` },
		}),
		env,
	);
const UP = "https://uploads.linear.app/a/b.png";

async function attachSetup(t: TestContext, upstream: () => Response) {
	const { env } = await setup(t);
	env.DB.raw.exec("INSERT INTO links (repo, linear_org_id, linear_team_id) VALUES ('o/r', 'org1', 'team1')");
	const seen: { url: string; init: RequestInit }[] = [];
	mockFetch(t, async (url, init) => {
		if (url.includes("/.well-known/jwks")) return Response.json(jwks);
		seen.push({ url, init });
		return upstream();
	});
	return { env, seen };
}

test("/runner/attachment rejects a missing or invalid OIDC token", async (t) => {
	const { env, seen } = await attachSetup(t, () => new Response("x"));
	assert.equal((await get(env, UP)).status, 401);
	assert.equal((await get(env, UP, "junk")).status, 401);
	assert.equal((await get(env, UP, token({ aud: "https://other" }))).status, 401);
	assert.equal(seen.filter((s) => s.url.includes("uploads")).length, 0);
});

test("/runner/attachment returns 400 for a URL outside uploads.linear.app", async (t) => {
	const { env, seen } = await attachSetup(t, () => new Response("x"));
	for (const u of ["https://evil.example/a.png", "http://uploads.linear.app/a", "https://uploads.linear.app.evil.example/a", "https://uploads.linear.app@evil.example/a", "nope", ""])
		assert.equal((await get(env, u, token())).status, 400, u);
	assert.equal(seen.filter((s) => !s.url.includes("jwks")).length, 0);
});

test("/runner/attachment returns 403 when the repository is not linked", async (t) => {
	const { env } = await attachSetup(t, () => new Response("x"));
	assert.equal((await get(env, UP, token({ repository: "o/unlinked" }))).status, 403);
});

test("/runner/attachment returns 413 over 25 MB", async (t) => {
	const { env } = await attachSetup(t, () => new Response("x", { headers: { "content-length": String(25 * 1024 * 1024 + 1) } }));
	assert.equal((await get(env, UP, token())).status, 413);
});

test("/runner/attachment streams the bytes with the upstream content type", async (t) => {
	const { env, seen } = await attachSetup(t, () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }));
	const r = await get(env, UP, token());
	assert.equal(r.status, 200);
	assert.equal(r.headers.get("content-type"), "image/png");
	assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [1, 2, 3]);
	const up = seen.find((s) => s.url === UP);
	assert.equal(header(up?.init, "Authorization"), "Bearer lin_tok");
});

// ---------- /runner/issue ----------

const ISSUE = {
	id: "lin-issue",
	identifier: "JOP-68",
	title: "Give each run the current issue",
	description: "New description",
	url: "https://linear.app/x/issue/JOP-68",
	state: { name: "In Progress", type: "started" },
	parent: null,
	children: { nodes: [] },
	comments: {
		nodes: [
			{ body: "second", createdAt: "2026-12-04T10:00:00.000Z", user: null, botActor: { name: "Feanor" } },
			{ body: "first", createdAt: "2026-12-03T10:00:00.000Z", user: { name: "James" }, botActor: null },
		],
	},
};

async function issueSetup(t: TestContext, issue: object | null = ISSUE) {
	const { env } = await setup(t);
	env.DB.raw.exec("INSERT INTO links (repo, linear_org_id, linear_team_id) VALUES ('o/r', 'org1', 'team1')");
	const calls: (Gql & { auth: string | undefined })[] = [];
	mockFetch(t, async (url, init) => {
		if (url.includes("/.well-known/jwks")) return Response.json(jwks);
		const { query, variables } = sentJson<Gql>(init);
		calls.push({ query, variables, auth: header(init, "Authorization") });
		return Response.json({ data: { issue } });
	});
	return { env, calls };
}

const getIssue = (env: TestEnv, id: string, tok?: string, method = "GET") =>
	relay.fetch(
		new Request(`${ORIGIN}/runner/issue?id=${encodeURIComponent(id)}`, {
			method,
			headers: tok === undefined ? {} : { authorization: `Bearer ${tok}` },
		}),
		env,
	);

test("/runner/issue returns the task's issue as it is now, comments oldest first", async (t) => {
	const { env, calls } = await issueSetup(t);
	const r = await getIssue(env, "lin-issue", token({ repository: "O/R" }));
	assert.equal(r.status, 200);
	assert.equal(r.headers.get("cache-control"), "no-store");
	assert.deepEqual(await r.json(), {
		id: "lin-issue",
		identifier: "JOP-68",
		title: "Give each run the current issue",
		description: "New description",
		url: "https://linear.app/x/issue/JOP-68",
		status: "In Progress",
		comments: [
			{ author: "James", createdAt: "2026-12-03T10:00:00.000Z", body: "first" },
			{ author: "Feanor", createdAt: "2026-12-04T10:00:00.000Z", body: "second" },
		],
		attachments: [],
	});
	assert.equal(calls.length, 1);
	assert.equal(calls[0]?.auth, "Bearer lin_tok");
	assert.match(calls[0]?.query ?? "", /comments\(last:20\)/);
	assert.deepEqual(calls[0]?.variables, { id: "lin-issue" });
});

test("the runner's reads go to the integration they name, and an older runner's to Linear", async (t) => {
	const file = "https://uploads.linear.app/a/b.png";
	const { env } = await issueSetup(t, { ...ISSUE, description: `see ![x](${file})` });
	const get = (path: string) => relay.fetch(new Request(`${ORIGIN}/runner/${path}`, { headers: { authorization: `Bearer ${token()}` } }), env);
	const named = await get("issue?integration=linear&id=lin-issue");
	assert.equal(named.status, 200);
	assert.deepEqual((await named.json<{ attachments: string[] }>()).attachments, [file]);
	assert.equal((await get("issue?id=lin-issue")).status, 200, "a runner from before origins names none");
	assert.notEqual((await get(`attachment?integration=linear&url=${file}`)).status, 404);
	// GitHub and the console have nothing to read again, GitHub holds no files, and the console only its own.
	for (const name of ["github", "console"]) assert.equal((await get(`issue?integration=${name}&id=7`)).status, 404);
	assert.equal((await get(`attachment?integration=github&url=${file}`)).status, 404);
	assert.equal((await get(`attachment?integration=console&url=${file}`)).status, 400);
	assert.equal((await get("issue?integration=slack&id=x")).status, 403);
	assert.equal((await get("issue?integration=../x&id=x")).status, 400);
	assert.equal((await post(env, "sub-issues", { integration: "slack", issue: "x", steps: [{ title: "s" }] }, token())).status, 403);
});

test("/runner/issue serves the parent and the sub-issues of a task's issue", async (t) => {
	// A sub-issue: its parent is the task's issue.
	let s = await issueSetup(t, { ...ISSUE, id: "child", parent: { id: "lin-issue" } });
	assert.equal((await getIssue(s.env, "child", token())).status, 200);
	// The parent: one of its sub-issues is the task's issue.
	s = await issueSetup(t, { ...ISSUE, id: "parent", children: { nodes: [{ id: "x" }, { id: "lin-issue" }] } });
	assert.equal((await getIssue(s.env, "parent", token())).status, 200);
});

test("/runner/issue refuses without a valid OIDC token, and any method but GET", async (t) => {
	const { env, calls } = await issueSetup(t);
	assert.equal((await getIssue(env, "lin-issue")).status, 401);
	assert.equal((await getIssue(env, "lin-issue", "junk")).status, 401);
	assert.equal((await getIssue(env, "lin-issue", token({ aud: "https://other" }))).status, 401);
	const past = Math.floor(Date.now() / 1000) - 10;
	assert.equal((await getIssue(env, "lin-issue", token({ exp: past }))).status, 401);
	assert.equal((await getIssue(env, "lin-issue", token(), "POST")).status, 405);
	assert.equal(calls.length, 0);
});

test("/runner/issue refuses an unlinked repository and an issue that isn't the task's", async (t) => {
	const { env, calls } = await issueSetup(t, { ...ISSUE, id: "someone-else" });
	assert.equal((await getIssue(env, "lin-issue", token({ repository: "o/unlinked" }))).status, 403);
	assert.equal(calls.length, 0);
	// Linked, but the issue belongs to no task of this repository.
	const r = await getIssue(env, "someone-else", token());
	assert.equal(r.status, 403);
	assert.equal(await r.text(), "not a task issue of this repository");
	// Another repository's task issue, in the same workspace.
	env.DB.raw.exec("INSERT INTO links (repo, linear_org_id, linear_team_id) VALUES ('o/other', 'org1', 'team2')");
	env.DB.raw.exec("INSERT INTO sessions VALUES ('someone-else', 'o/other', 3, 's2')");
	assert.equal((await getIssue(env, "someone-else", token())).status, 403);
	assert.equal((await getIssue(env, "someone-else", token({ repository: "o/other" }))).status, 200);
});

test("/runner/issue returns 400 without an id, 404 for no issue and 502 when Linear fails", async (t) => {
	let s = await issueSetup(t);
	assert.equal((await getIssue(s.env, "", token())).status, 400);
	assert.equal((await getIssue(s.env, "x".repeat(101), token())).status, 400);
	s = await issueSetup(t, null);
	assert.equal((await getIssue(s.env, "nope", token())).status, 404);
	s = await issueSetup(t, { id: "lin-issue" });
	assert.equal((await getIssue(s.env, "lin-issue", token())).status, 502);
});

// ---------- /runner/sub-issues ----------

const parent = { id: "p-uuid", identifier: "JOP-37", url: "https://linear.app/x/issue/JOP-37", team: { id: "team1" }, project: { id: "proj1" } };
const STEPS = [
	{ title: "Add the seams", description: "Ships isMention." },
	{ title: "Add the Linear app", description: "Ships agent sessions." },
];

async function subSetup(t: TestContext, { parentIssue = parent }: { parentIssue?: object | null } = {}) {
	const { env } = await setup(t);
	env.DB.raw.exec("INSERT INTO links (repo, linear_org_id, linear_team_id) VALUES ('o/r', 'org1', 'team1')");
	const calls: (Gql & { auth: string | undefined })[] = [];
	let n = 0;
	mockFetch(t, async (url, init) => {
		if (url.includes("/.well-known/jwks")) return Response.json(jwks);
		const { query, variables } = sentJson<Gql>(init);
		calls.push({ query, variables, auth: header(init, "Authorization") });
		if (query.includes("issue(id")) return Response.json({ data: { issue: parentIssue } });
		if (query.includes("issueCreate")) {
			n++;
			return Response.json({ data: { issueCreate: { issue: { id: `c${n}`, identifier: `JOP-${40 + n}`, url: `https://linear.app/x/issue/JOP-${40 + n}` } } } });
		}
		return Response.json({ data: { issueRelationCreate: { success: true } } });
	});
	return { env, calls };
}

test("/runner/sub-issues creates ordered sub-issues blocked by the one before", async (t) => {
	const { env, calls } = await subSetup(t);
	const r = await post(env, "sub-issues", { issue: "p-uuid", spec: "specs/x.md", steps: STEPS }, token());
	assert.equal(r.status, 200);
	assert.deepEqual(await r.json(), [
		{ step: 1, title: "Add the seams", identifier: "JOP-41", url: "https://linear.app/x/issue/JOP-41" },
		{ step: 2, title: "Add the Linear app", identifier: "JOP-42", url: "https://linear.app/x/issue/JOP-42" },
	]);
	assert.ok(calls.every((c) => c.auth === "Bearer lin_tok"));
	const creates = calls.filter((c) => c.query.includes("issueCreate")).map((c) => c.variables.i);
	assert.deepEqual(creates[0], { teamId: "team1", projectId: "proj1", parentId: "p-uuid", title: "Add the seams", description: stepIssueDescription(parent, STEPS[0] ?? {}, 0, 2, "specs/x.md") });
	assert.equal(creates[1]?.title, "Add the Linear app");
	assert.ok(creates.every((i) => !("labelIds" in i)));
	const rels = calls.filter((c) => c.query.includes("issueRelationCreate"));
	assert.equal(rels.length, 1);
	assert.deepEqual(rels[0]?.variables.i, { issueId: "c1", relatedIssueId: "c2", type: "blocks" });
});

test("/runner/sub-issues omits the project when the parent has none", async (t) => {
	const { env, calls } = await subSetup(t, { parentIssue: { ...parent, project: null } });
	assert.equal((await post(env, "sub-issues", { issue: "p-uuid", steps: STEPS }, token())).status, 200);
	assert.ok(!("projectId" in (calls.find((c) => c.query.includes("issueCreate"))?.variables.i ?? { projectId: "missing call" })));
});

test("/runner/sub-issues refuses without a valid OIDC token", async (t) => {
	const { env, calls } = await subSetup(t);
	const body = { issue: "p-uuid", steps: STEPS };
	assert.equal((await post(env, "sub-issues", body)).status, 401);
	assert.equal((await post(env, "sub-issues", body, "junk")).status, 401);
	assert.equal((await post(env, "sub-issues", body, token({ aud: "https://other" }))).status, 401);
	assert.equal(calls.length, 0);
});

test("/runner/sub-issues refuses an unlinked repository, an unlinked workspace and a foreign parent", async (t) => {
	const { env, calls } = await subSetup(t);
	const body = { issue: "p-uuid", steps: STEPS };
	assert.equal((await post(env, "sub-issues", body, token({ repository: "o/unlinked" }))).status, 403);
	// A link whose workspace was removed has no app token.
	env.DB.raw.exec("PRAGMA foreign_keys = OFF; INSERT INTO links (repo, linear_org_id, linear_team_id) VALUES ('o/ghost', 'no-such-org', 't')");
	assert.equal((await post(env, "sub-issues", body, token({ repository: "o/ghost" }))).status, 403);
	assert.equal(calls.length, 0);

	const other = await subSetup(t, { parentIssue: null });
	assert.equal((await post(other.env, "sub-issues", body, token())).status, 403);
	assert.equal(other.calls.some((c) => c.query.includes("issueCreate")), false);
});

test("/runner/sub-issues validates the payload", async (t) => {
	const { env } = await subSetup(t);
	for (const b of [{}, { issue: "p" }, { issue: "p", steps: [] }, { issue: "p", steps: [{ title: " " }] }, { issue: 5, steps: STEPS }])
		assert.equal((await post(env, "sub-issues", b, token())).status, 400);
});

// ---------- /runner/token ----------

test("/runner/token returns an installation token for the calling repository only", async (t) => {
	const { env } = await setup(t);
	env.DB.raw.exec("INSERT INTO installations (repo, github_installation_id) VALUES ('o/r', 99)");
	env.GITHUB_APP_ID = "1";
	env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
	let minted: { url: string; body: unknown } | undefined;
	const base = globalThis.fetch;
	mockFetch(t, async (url, init) => {
		if (url.startsWith("https://api.github.com/app/installations/")) {
			minted = { url, body: sentJson(init) };
			return Response.json({ token: "ghs_x" });
		}
		return base(url, init);
	});
	const r = await post(env, "token", {}, token());
	assert.equal(r.status, 200);
	assert.deepEqual(await r.json(), { token: "ghs_x" });
	assert.equal(minted?.url, "https://api.github.com/app/installations/99/access_tokens");
	assert.deepEqual(minted?.body, { repositories: ["r"] });
	assert.equal((await post(env, "token", {}, token({ repository: "o/other" }))).status, 404);
	assert.equal((await post(env, "token", {}, undefined)).status, 401);
});

const record = (over: Record<string, unknown> = {}) => ({
	issue: 7,
	linear: "lin-issue",
	stage: "implement",
	run_url: "https://github.com/o/r/actions/runs/1",
	preset: "pipeline",
	worker: "builder",
	model: "opus",
	effort: "high",
	budget_usd: null,
	cost_usd: 1.5,
	started_at: "2026-12-10T10:00:00.000Z",
	duration_ms: 60_000,
	result: "handoff",
	questions: 0,
	trace_id: null,
	...over,
});
const getSteps = (env: TestEnv, query: string, tok?: string) =>
	relay.fetch(new Request(`${ORIGIN}/runner/steps${query}`, { headers: tok === undefined ? {} : { authorization: `Bearer ${tok}` } }), env);

test("/runner/trace stores a step for the calling repository, and /runner/steps reads it back", async (t) => {
	const { env, linear } = await setup(t);
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r'), (2, 'o/other')");
	assert.equal((await post(env, "trace", record(), token())).status, 200);
	// The repository comes from the token, in any case, never from the body.
	assert.equal((await post(env, "trace", record({ stage: "handoff", started_at: "2026-12-10T10:02:00.000Z", repo: "o/other" }), token({ repository: "O/R" }))).status, 200);
	assert.equal((await post(env, "trace", record({ issue: 8 }), token())).status, 200);
	assert.deepEqual(
		env.DB.raw.prepare("SELECT repo, issue, stage FROM steps ORDER BY id").all().map((r) => ({ ...r })),
		[
			{ repo: "o/r", issue: 7, stage: "implement" },
			{ repo: "o/r", issue: 7, stage: "handoff" },
			{ repo: "o/r", issue: 8, stage: "implement" },
		],
	);
	const r = await getSteps(env, "?issue=7", token());
	assert.equal(r.status, 200);
	const { steps } = await r.json<{ steps: Record<string, unknown>[] }>();
	assert.deepEqual(steps, [record(), record({ stage: "handoff", started_at: "2026-12-10T10:02:00.000Z" })]);
	// No budget raise yet.
	assert.equal((await (await getSteps(env, "?issue=7", token())).json<{ budget_usd: unknown }>()).budget_usd, null);
	// Another repository sees none of them.
	assert.deepEqual(await (await getSteps(env, "?issue=7", token({ repository: "o/other" }))).json(), { steps: [], budget_usd: null });
	// Nothing went to Linear.
	assert.equal(linear.length, 0);
});

test("/runner/trace and /runner/steps refuse without a valid token, with the wrong method, and for a repository without the App", async (t) => {
	const { env } = await setup(t);
	assert.equal((await post(env, "trace", record())).status, 401);
	assert.equal((await post(env, "trace", record(), "junk")).status, 401);
	assert.equal((await getSteps(env, "?issue=7")).status, 401);
	assert.equal((await post(env, "issue", {}, token())).status, 405);
	// o/r has no installation in this test.
	assert.equal((await post(env, "trace", record(), token())).status, 403);
	assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM steps").get()?.n, 0);
});

test("/runner/trace and /runner/steps reject bad bodies and queries with 400", async (t) => {
	const { env } = await setup(t);
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r')");
	const bad = [
		record({ issue: "7" }),
		record({ issue: 0 }),
		record({ stage: "" }),
		record({ effort: "huge" }),
		record({ cost_usd: -1 }),
		record({ started_at: "yesterday" }),
		record({ duration_ms: 1.5 }),
		record({ questions: 2 }),
		record({ result: undefined }),
		record({ model: "x".repeat(101) }),
		record({ trace_id: "1" }),
	];
	for (const body of bad) {
		const r = await post(env, "trace", body, token());
		assert.equal(r.status, 400, JSON.stringify(body));
		assert.match(await r.text(), /runner trace/);
	}
	const raw = await relay.fetch(new Request(`${ORIGIN}/runner/trace`, { method: "POST", headers: { authorization: `Bearer ${token()}` }, body: "{oops" }), env);
	assert.equal(raw.status, 400);
	for (const q of ["", "?issue=", "?issue=abc", "?issue=0", "?issue=-1", "?issue=1.5"]) assert.equal((await getSteps(env, q, token())).status, 400, q);
	assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM steps").get()?.n, 0);
});

const budgetOf = async (env: TestEnv, issue: number, tok: string) =>
	(await (await getSteps(env, `?issue=${issue}`, tok)).json<{ budget_usd: number | null }>()).budget_usd;

test("/runner/budget stores a raise for the calling repository's task, a newer one replacing it, and /runner/steps returns it", async (t) => {
	const { env, linear } = await setup(t);
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r'), (2, 'o/other')");
	assert.equal((await post(env, "budget", { issue: 7, budget_usd: 12.5 }, token())).status, 200);
	assert.equal(await budgetOf(env, 7, token()), 12.5);
	// A newer raise replaces it; the repository comes from the token, in any case, never from the body.
	assert.equal((await post(env, "budget", { issue: 7, budget_usd: 20, repo: "o/other" }, token({ repository: "O/R" }))).status, 200);
	assert.equal(await budgetOf(env, 7, token()), 20);
	assert.deepEqual(
		env.DB.raw.prepare("SELECT repo, issue, budget_usd FROM budgets").all().map((r) => ({ ...r })),
		[{ repo: "o/r", issue: 7, budget_usd: 20 }],
	);
	// Another issue, and another repository's same issue, have none.
	assert.equal(await budgetOf(env, 8, token()), null);
	assert.equal(await budgetOf(env, 7, token({ repository: "o/other" })), null);
	assert.equal(linear.length, 0);
});

test("/runner/budget refuses without a valid token, and for a repository without the App", async (t) => {
	const { env } = await setup(t);
	assert.equal((await post(env, "budget", { issue: 7, budget_usd: 10 })).status, 401);
	assert.equal((await post(env, "budget", { issue: 7, budget_usd: 10 }, "junk")).status, 401);
	// o/r has no installation in this test.
	assert.equal((await post(env, "budget", { issue: 7, budget_usd: 10 }, token())).status, 403);
	assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM budgets").get()?.n, 0);
});

test("/runner/budget rejects bad bodies with 400", async (t) => {
	const { env } = await setup(t);
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r')");
	for (const body of [{}, { issue: 7 }, { budget_usd: 10 }, { issue: "7", budget_usd: 10 }, { issue: 0, budget_usd: 10 }, { issue: 7, budget_usd: 0 }, { issue: 7, budget_usd: -1 }, { issue: 7, budget_usd: "10" }, { issue: 7, budget_usd: 1e9 }]) {
		const r = await post(env, "budget", body, token());
		assert.equal(r.status, 400, JSON.stringify(body));
		assert.match(await r.text(), /runner budget/);
	}
	const raw = await relay.fetch(new Request(`${ORIGIN}/runner/budget`, { method: "POST", headers: { authorization: `Bearer ${token()}` }, body: "{oops" }), env);
	assert.equal(raw.status, 400);
	assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM budgets").get()?.n, 0);
});

// ---------- the runner's activity rows (runner-activity.ts) ----------

const activityRows = (env: TestEnv) => env.DB.raw.prepare("SELECT * FROM activity ORDER BY at, id").all();

test("POST /runner/activity with a kind writes the runner's row, with the task's IDs and the run from the token", async (t) => {
	const { env, linear } = await setup(t);
	// The task's Linear identifier and workspace are on its earlier rows.
	env.DB.raw.exec("INSERT INTO activity (id, at, level, source, kind, outcome, integration, account, external_ref, external_session, repo, issue, message) VALUES ('01', 1, 'info', 'linear', 'dispatch.sent', 'ok', 'linear', 'org1', 'JOP-1', 'sess1', 'o/r', 7, 'Dispatched')");
	const tok = token({ run_id: "555", repository: "O/R" });
	assert.equal((await post(env, "activity", { kind: "run.started", issue: 7, data: { event: "linear-agent" } }, tok)).status, 200);
	assert.equal((await post(env, "activity", { kind: "stage.started", issue: 7, stage: "implement", data: { model: "opus" } }, tok)).status, 200);
	assert.equal((await post(env, "activity", { kind: "stage.finished", issue: 7, stage: "implement", failed: false, duration_ms: 1200, cost_usd: 0.42, data: { result: "handoff", model: "opus" } }, tok)).status, 200);
	assert.equal((await post(env, "activity", { kind: "gate.blocked", issue: 7, stage: "spec", data: { gate: "approval" } }, tok)).status, 200);
	assert.equal((await post(env, "activity", { kind: "budget.blocked", issue: 7, stage: "spec", data: { budget_usd: 5, spent_usd: 4.5 } }, tok)).status, 200);
	assert.equal(linear.length, 0, "a log row posts nothing to Linear");
	const rows = activityRows(env).slice(1);
	assert.deepEqual(rows.map((r) => r.kind), ["run.started", "stage.started", "stage.finished", "gate.blocked", "budget.blocked"]);
	for (const r of rows) {
		assert.equal(r.source, "runner");
		assert.equal(r.repo, "o/r");
		assert.equal(r.issue, 7);
		assert.equal(r.run_id, "555");
		assert.equal(r.integration, "linear");
		assert.equal(r.external_session, "sess1");
		assert.equal(r.external_ref, "JOP-1");
		assert.equal(r.account, "org1");
	}
	assert.equal(rows[0]?.message, "Run started for o/r #7");
	assert.equal(rows[2]?.message, "Finished `implement` on o/r #7");
	assert.equal(rows[2]?.duration_ms, 1200);
	assert.equal(rows[2]?.cost_usd, 0.42);
	assert.equal(rows[3]?.outcome, "blocked");
	assert.equal(rows[3]?.message, "`spec` on o/r #7 is held at the approval gate");
	assert.equal(rows[4]?.message, "`spec` on o/r #7 stopped at its budget ($4.50 of $5.00)");
});

test("POST /runner/activity: a task with no Linear session is GitHub's; a failed stage is a warn row", async (t) => {
	const { env } = await setup(t);
	assert.equal((await post(env, "activity", { kind: "stage.finished", issue: 8, stage: "triage", failed: true }, token())).status, 200);
	const [row] = activityRows(env);
	assert.equal(row?.integration, "github");
	assert.equal(row?.external_session, null);
	assert.equal(row?.outcome, "failed");
	assert.equal(row?.level, "warn");
	assert.equal(row?.run_id, null, "a token without run_id");
});

test("POST /runner/activity refuses an unknown kind, a stage that isn't a name, and data its kind doesn't declare", async (t) => {
	const { env } = await setup(t);
	const tok = token();
	assert.equal((await post(env, "activity", { kind: "webhook.received", issue: 7 }, tok)).status, 400);
	assert.equal((await post(env, "activity", { kind: "stage.started", issue: 7, stage: "two words" }, tok)).status, 400);
	const bad = await post(env, "activity", { kind: "stage.started", issue: 7, stage: "spec", data: { prompt: "the whole prompt" } }, tok);
	assert.equal(bad.status, 400);
	assert.match(await bad.text(), /stage\.started data/);
	assert.equal((await post(env, "activity", { kind: "run.started", issue: 7 })).status, 401);
	assert.equal(activityRows(env).length, 0);
});

test("run.finished: success is ok, failure failed, and a cancel is stopped only after a console or Linear stop", async (t) => {
	const { env } = await setup(t);
	const finish = async (run_id: string, status: string) => {
		await post(env, "activity", { kind: "run.started", issue: 7 }, token({ run_id }));
		await post(env, "activity", { kind: "run.finished", issue: 7, data: { status } }, token({ run_id }));
		const rows = activityRows(env);
		return rows[rows.length - 1];
	};
	assert.equal((await finish("1", "success"))?.outcome, "ok");
	const failed = await finish("2", "failure");
	assert.equal(failed?.outcome, "failed");
	assert.equal(failed?.level, "error");
	const timedOut = await finish("3", "cancelled");
	assert.equal(timedOut?.outcome, "failed", "a cancel with no stop is a timeout or a cancel in GitHub");
	assert.equal(timedOut?.message, "Run for o/r #7 was cancelled or timed out");
	// A stop's dispatch after this run started, as it is now and as rows from before `factory-event` have it.
	const sent = [["4", '{"event_type":"factory-event","event":"stop"}'], ["5", '{"event_type":"console-stop"}'], ["6", '{"event_type":"factory-event","event":"replied"}']] as const;
	for (const [id, data] of sent) {
		env.DB.raw.exec("DELETE FROM activity WHERE kind = 'dispatch.sent'");
		await post(env, "activity", { kind: "run.started", issue: 7 }, token({ run_id: id }));
		env.DB.raw.exec(`INSERT INTO activity (id, at, level, source, kind, outcome, repo, issue, message, data) VALUES ('zz${id}', ${Date.now() + 1}, 'info', 'console', 'dispatch.sent', 'ok', 'o/r', 7, 'Dispatched', '${data}')`);
		await post(env, "activity", { kind: "run.finished", issue: 7, data: { status: "cancelled" } }, token({ run_id: id }));
		const end = activityRows(env).find((r) => r.kind === "run.finished" && r.run_id === id);
		assert.equal(end?.outcome, id === "6" ? "failed" : "stopped", data);
		assert.equal(end?.message, `Run for o/r #7 was ${id === "6" ? "cancelled or timed out" : "stopped"}`);
	}
});

test("GET /runner/activity?issue= gives the task's recent rows in the token's repository only, newest first", async (t) => {
	const { env } = await setup(t);
	for (const [id, at, repo, issue] of [["a", 1, "o/r", 7], ["b", 3, "o/r", 7], ["c", 2, "o/other", 7], ["d", 4, "o/r", 8]] as const)
		env.DB.raw.exec(`INSERT INTO activity (id, at, level, source, kind, outcome, repo, issue, message) VALUES ('${id}', ${at}, 'warn', 'runner', 'stage.finished', 'failed', '${repo}', ${issue}, 'm')`);
	const get = (query: string, tok?: string) =>
		relay.fetch(new Request(`${ORIGIN}/runner/activity${query}`, { headers: tok === undefined ? {} : { authorization: `Bearer ${tok}` } }), env);
	const r = await get("?issue=7", token());
	assert.equal(r.status, 200);
	const body: { data: { id: string; at: string }[] } = await r.json();
	assert.deepEqual(body.data.map((row) => row.id), ["b", "a"]);
	assert.equal(body.data[0]?.at, new Date(3).toISOString());
	assert.equal((await get("?issue=7")).status, 401);
	assert.equal((await get("?issue=seven", token())).status, 400);
});

// ---------- isolation (specs/data-access-layer.md, Validation: Relay, /runner isolation) ----------

test("a token for A reads and writes no B rows through any /runner route", async (t) => {
	// A is o/r (the token's repository); B is o/b, with its own task #5, steps, budget, activity and link.
	const env: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: "k", LINEAR_CLIENT_ID: "lid", GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
	await saveWorkspace(env, "org1", "app-user", { access_token: "lin_tok" });
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r'), (2, 'o/b')");
	env.DB.raw.exec("INSERT INTO links VALUES ('org1', 'ta', '', 'o/r'), ('org1', 'tb', '', 'o/b')");
	env.DB.raw.exec("INSERT INTO sessions VALUES ('lin-a', 'o/r', 7, 'sess-a'), ('lin-b', 'o/b', 5, 'sess-b')");
	env.DB.raw.exec("INSERT INTO budgets VALUES ('o/b', 5, 40, '2026-12-01T00:00:00Z')");
	env.DB.raw.exec(`INSERT INTO steps (repo, issue, stage, run_url, preset, worker, model, cost_usd, started_at, duration_ms, result) VALUES ('o/b', 5, 'triage', 'u', 'p', 'w', 'm', 1, '2026-12-01T00:00:00Z', 1, 'end')`);
	env.DB.raw.exec(`INSERT INTO activity (id, at, level, source, kind, outcome, integration, account, external_ref, repo, issue, message, data)
		VALUES ('b1', 1, 'info', 'linear', 'dispatch.sent', 'ok', 'linear', 'org-b', 'JOP-B', 'o/b', 5, 'B dispatched', '{"event_type":"console-stop"}')`);
	const rowsOf = (repo: string) =>
		["steps", "budgets", "sessions", "links", "task_origins", "routes", "installations", "activity"].map((table) => JSON.stringify(env.DB.raw.prepare(`SELECT * FROM ${table} WHERE repo = ?`).all(repo)));
	const before = rowsOf("o/b");

	const linear: Gql[] = [];
	const minted: string[] = [];
	mockFetch(t, async (url, init) => {
		if (url.includes("/.well-known/jwks")) return Response.json(jwks);
		if (url.startsWith("https://api.github.com/app/installations/")) {
			minted.push(url);
			return Response.json({ token: "ghs_a" });
		}
		if (url.startsWith("https://uploads.linear.app/")) return new Response("file", { headers: { "content-type": "text/plain" } });
		const q = sentJson<Gql>(init);
		linear.push(q);
		// B's Linear issue, as Linear would answer anyone in the workspace.
		if (q.query.includes("issue(id:$id){\n\tid identifier")) return Response.json({ data: { issue: { id: "lin-b", identifier: "JOP-B", title: "B", url: "u", children: { nodes: [] }, comments: { nodes: [] } } } });
		return Response.json({ data: { ok: true } });
	});
	const a = token({ run_id: 4242 });
	const get = (route: string) => relay.fetch(new Request(`${ORIGIN}/runner/${route}`, { headers: { authorization: `Bearer ${a}` } }), env);

	// Reads: B's task number from A's token finds nothing of B's.
	assert.deepEqual(await (await get("steps?issue=5")).json(), { steps: [], budget_usd: null });
	assert.deepEqual(await (await get("activity?issue=5")).json(), { data: [] });
	assert.equal((await get("issue?id=lin-b")).status, 403, "B's Linear issue isn't one of A's tasks");
	// Posting to B's task: no session of A's, so nothing reaches B's agent session.
	for (const route of ["message", "state", "activity"]) assert.equal((await post(env, route, { issue: 5, text: "x", type: "thought", body: "x", stage: "s" }, a)).status, 404, route);
	assert.deepEqual(linear.filter((q) => q.query.startsWith("mutation")), [], "nothing was posted to B's session or issue");

	// Writes: always to A, even when the body names B or B's task.
	assert.equal((await post(env, "trace", record({ issue: 5, repo: "o/b" }), a)).status, 200);
	assert.equal((await post(env, "budget", { issue: 5, budget_usd: 99, repo: "o/b" }, a)).status, 200);
	assert.equal((await post(env, "activity", { kind: "run.finished", issue: 5, data: { status: "cancelled" }, repo: "o/b" }, a)).status, 200);
	assert.equal((await post(env, "token", { repo: "o/b" }, a)).status, 200);
	assert.deepEqual(minted, ["https://api.github.com/app/installations/1/access_tokens"], "the token is A's installation's");
	// Sub-issues go to Linear in A's linked workspace; the route writes no D1 row at all.
	await post(env, "sub-issues", { issue: "lin-b", steps: [{ title: "s", description: "d" }], repo: "o/b" }, a);

	assert.deepEqual(rowsOf("o/b"), before, "no B row was written, changed or removed");
	assert.deepEqual(env.DB.raw.prepare("SELECT repo, issue FROM steps WHERE repo = 'o/r'").all().map((r) => ({ ...r })), [{ repo: "o/r", issue: 5 }]);
	assert.deepEqual(env.DB.raw.prepare("SELECT budget_usd FROM budgets WHERE repo = 'o/r'").all().map((r) => ({ ...r })), [{ budget_usd: 99 }]);
	// A's run.finished took nothing from B's rows: no Linear IDs, and B's stop doesn't make A's cancel a stop.
	const finished = env.DB.raw.prepare("SELECT repo, integration, account, external_ref, outcome FROM activity WHERE kind = 'run.finished'").get();
	assert.deepEqual({ ...finished }, { repo: "o/r", integration: "github", account: null, external_ref: null, outcome: "failed" });
});
