import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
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
import { issueBody, pendingState } from "./new-task.ts";
import { d1, fakeAuth, fakeCtx, fakeOidc, fakeR2, mockFetch, reply, sentJson } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import type { TaskView } from "./types/api.ts";
import type { FetchFn } from "./types/fetch.ts";
import { imageType, MAX_IMAGE_BYTES, pruneUploads, uploadsIn } from "./uploads.ts";

beforeEach(() => {
	clearCache();
	clearVisibleCache();
});

const SYSTEM = systemAccess("test");
const HOST = "https://console.example.com";
const KEY = "k";
const DAY = 86_400_000;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const cookie = (await consoleCookie({ TOKEN_ENCRYPTION_KEY: KEY } as TestEnv, { login: "james", id: 1, token: "u" })).split(";")[0] ?? ""; // only the key is read

interface Issue {
	number: number;
	title: string;
	body: string;
	createdAt: string;
	state: string;
	comments: string[];
}
interface Payload {
	kind: string;
	origin: { integration: string; can: Record<string, boolean>; ref: string };
	via: string | null;
	author: string;
	attachments: string[];
	item: { title: string; description: string; url: string } | null;
}

/** o/r and o/readonly on a relay with images; the user can push only to o/r. */
function world() {
	const bucket = fakeR2();
	const env: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: KEY, LINEAR_CLIENT_ID: "c", TRACES: bucket };
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r'), (1, 'o/readonly')");
	const issues: Issue[] = [];
	const dispatches: { event_type: string; client_payload: Payload }[] = [];
	const runs: Record<string, unknown>[] = [];
	const fail = { dispatch: false, issue: false };
	const fetchImpl: FetchFn = (url, init = {}) => {
		const path = url.replace("https://api.github.com", "");
		const posted = init.method === "POST";
		if (path === "/repos/o/r") return Promise.resolve(reply({ permissions: { push: true } }));
		if (path === "/repos/o/readonly") return Promise.resolve(reply({ permissions: { pull: true } }));
		if (path === "/graphql")
			return Promise.resolve(reply({ data: { repository: { issues: { nodes: issues.map((i) => ({ ...i, url: `https://github.com/o/r/issues/${i.number}`, updatedAt: i.createdAt, comments: { nodes: i.comments.map((body, n) => ({ databaseId: n + 1, body })) } })) } } } }));
		if (path.endsWith("/contents/.factory/factory.yaml")) return Promise.resolve(reply("name: F\nblueprint:\n  stages:\n    triage: { worker: builder, to: spec }\n    spec: { worker: builder, to: end }\n"));
		if (path.includes("/actions/runs")) return Promise.resolve(reply({ workflow_runs: runs }));
		if (path === "/repos/o/r/issues" && posted) {
			if (fail.issue) return Promise.resolve(reply({ message: "Issues are disabled" }, false, 410));
			const sent = sentJson<{ title: string; body: string }>(init);
			const number = issues.length + 20;
			issues.push({ ...sent, number, createdAt: new Date().toISOString(), state: "OPEN", comments: [] });
			return Promise.resolve(reply({ number, html_url: `https://github.com/o/r/issues/${number}` }, true, 201));
		}
		const one = issues.find((i) => path === `/repos/o/r/issues/${i.number}`);
		if (one) return Promise.resolve(reply({ title: one.title, body: one.body, html_url: `https://github.com/o/r/issues/${one.number}` }));
		if (path.endsWith("/dispatches")) {
			if (fail.dispatch) return Promise.resolve(reply({ message: "nope" }, false, 403));
			dispatches.push(sentJson(init));
			return Promise.resolve(reply("", true, 204));
		}
		return Promise.resolve(reply({ message: "Not Found" }, false, 404));
	};
	const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
		const ctx = fakeCtx();
		const raw = body instanceof Uint8Array ? new Uint8Array(body) : body === undefined ? undefined : JSON.stringify(body);
		const r = await handleApi(new Request(`${HOST}/api${path}`, { method, headers: { cookie, ...headers }, body: raw }), env, fetchImpl, fakeAuth(), ctx);
		await ctx.settled();
		return r;
	};
	const task = async (issue: number) => (await (await api("GET", "/repos/o/r/tasks")).json<{ tasks: TaskView[] }>()).tasks.find((t) => t.issue === issue);
	const upload = async (bytes = PNG) => (await api("POST", "/repos/o/r/uploads", bytes)).json<{ id: string; url: string }>();
	const rows = (table: string) => env.DB.raw.prepare(`SELECT * FROM ${table}`).all().map((r) => ({ ...r }));
	return { env, bucket, issues, dispatches, runs, fail, api, task, upload, rows, fetchImpl };
}
const error = async (r: Response) => (await r.json<{ error: string }>()).error;

// ---------- New task ----------

test("New task creates the tracking issue, records the console as the origin and starts the first run", async () => {
	const w = world();
	const image = await w.upload();
	const description = `It breaks.\n\n![shot](${image.url})\n![other](https://example.com/a.png)`;
	const r = await w.api("POST", "/repos/o/r/tasks", { title: "  Fix the login page ", description });
	assert.equal(r.status, 200);
	assert.deepEqual(await r.json(), { ok: true, issue: 20, started: true });
	const issue = w.issues[0];
	assert.equal(issue?.title, "Fix the login page");
	// GitHub can't read a private image, so the issue links to it; other images stay.
	assert.equal(issue?.body, `Tracking issue for a task asked in the Feanor console by james.\n\nIt breaks.\n\n[shot](${image.url})\n![other](https://example.com/a.png)`);

	assert.deepEqual(await originOf(SYSTEM, w.env.DB, "o/r", 20), { integration: "console", repo: "o/r", issue: 20, ref: "o/r#20", session: null, thread: null, account: null, url: null });
	const sent = w.dispatches[0];
	assert.equal(sent?.event_type, "factory-event");
	assert.equal(sent?.client_payload.kind, "requested");
	assert.equal(sent?.client_payload.origin.integration, "console");
	assert.equal(sent?.client_payload.origin.can["converse"], true, "so questions wait in the console");
	assert.equal(sent?.client_payload.author, "james");
	assert.equal(sent?.client_payload.item?.description, description, "the run gets the images themselves");
	assert.deepEqual(sent?.client_payload.attachments, [image.url]);
	assert.equal(w.rows("uploads")[0]?.["issue"], 20, "the image belongs to the task now");
	// What was written stays out of the activity log.
	assert.ok(!JSON.stringify(w.rows("activity")).includes("It breaks"));
});

test("New task refuses an empty or too long text, another site's request, and a repository the user can't push to", async () => {
	const w = world();
	assert.match(await error(await w.api("POST", "/repos/o/r/tasks", { title: " " })), /title/);
	assert.equal((await w.api("POST", "/repos/o/r/tasks", {})).status, 400);
	assert.equal((await w.api("POST", "/repos/o/r/tasks", { title: "x".repeat(257) })).status, 400);
	assert.equal((await w.api("POST", "/repos/o/r/tasks", { title: "x", description: "y".repeat(40_001) })).status, 400);
	assert.equal((await w.api("POST", "/repos/o/r/tasks", { title: "x" }, { origin: "https://evil.example" })).status, 403);
	assert.equal((await w.api("POST", "/repos/o/readonly/tasks", { title: "x" })).status, 404);
	assert.equal(w.issues.length + w.dispatches.length + w.rows("task_origins").length, 0);
	w.fail.issue = true;
	assert.ok((await w.api("POST", "/repos/o/r/tasks", { title: "x" })).status >= 400);
	assert.equal(w.rows("task_origins").length, 0);
});

test("a new task shows before its first run, and one that never started can be tried again", async () => {
	const w = world();
	w.fail.dispatch = true;
	assert.deepEqual(await (await w.api("POST", "/repos/o/r/tasks", { title: "Try me", description: "Please." })).json(), { ok: true, issue: 20, started: false });
	let t = await w.task(20);
	assert.equal(t?.pending, true);
	assert.equal(t?.status, "running");
	assert.deepEqual(t?.origin, { integration: "console", name: "Console", label: "o/r#20", url: null });
	assert.equal((await w.api("POST", "/repos/o/r/tasks/20/reply", { text: "hi" })).status, 409);

	const issue = w.issues[0];
	assert.ok(issue);
	issue.createdAt = new Date(Date.now() - 5 * 60_000).toISOString();
	clearCache();
	t = await w.task(20);
	assert.equal(t?.status, "failed");
	assert.match(t?.error ?? "", /didn't start/);
	w.fail.dispatch = false;
	assert.equal((await w.api("POST", "/repos/o/r/tasks/20/retry")).status, 200);
	const again = w.dispatches[0]?.client_payload;
	assert.equal(again?.kind, "requested");
	assert.deepEqual([again?.item?.title, again?.item?.description], ["Try me", "Please."]);

	issue.state = "CLOSED";
	clearCache();
	assert.equal(await w.task(20), undefined, "closing the issue drops it");
});

test("once a run saved the task, it shows what was asked; an issue nobody asked for in the console doesn't show", async () => {
	const w = world();
	await w.api("POST", "/repos/o/r/tasks", { title: "T" });
	const state: TaskState = {
		issue: 20, next: "triage", waiting: "triage", thread: [], outputs: {}, runs: [], origin: { integration: "console", displayName: "Console" },
		request: "Requested by james in Console:\n\nPlease.\n\nURL: https://github.com/o/r/issues/20\nGitHub tracking issue: https://github.com/o/r/issues/20\ntitle: #20 T\ndescription:\nPlease.",
	};
	w.issues[0]?.comments.push(writeState(state));
	w.issues.push({ number: 99, title: "A bug", body: "b", createdAt: new Date().toISOString(), state: "OPEN", comments: [] });
	const t = await w.task(20);
	assert.equal(t?.pending, false);
	assert.equal(t?.requester, "james");
	assert.equal(t?.request, "Please.");
	assert.equal(await w.task(99), undefined);
});

test("pendingState: running for a minute or while a run is active, then failed", () => {
	const now = Date.now();
	const at = (ms: number) => ({ number: 1, createdAt: new Date(now - ms).toISOString() });
	assert.equal(pendingState(at(30_000), false, "triage", now).running, true);
	assert.equal(pendingState(at(90_000), true, "triage", now).running, true);
	const late = pendingState(at(90_000), false, "triage", now);
	assert.equal(late.running, false);
	assert.equal(late.state.failed?.stage, "triage");
	assert.equal(pendingState({ number: 1 }, false, "triage", now).running, false);
});

test("issueBody without a description is only the intro", () => assert.equal(issueBody("james", "", []), "Tracking issue for a task asked in the Feanor console by james."));

// ---------- answers go back to the origin ----------

const waiting = (issue: number, over: Partial<TaskState>): string => writeState({ issue, next: "spec", waiting: "spec", request: "r", thread: [], outputs: {}, runs: [], ...over });

test("an answer in the console is posted to a GitHub task's issue", async (t) => {
	const w = world();
	const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	w.env.GITHUB_APP_ID = "1";
	w.env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
	const posted: { path: string; body: string }[] = [];
	mockFetch(t, (url, init) => {
		if (url.endsWith("/access_tokens")) return Response.json({ token: "ghs" }, { status: 201 });
		posted.push({ path: url.replace("https://api.github.com", ""), body: sentJson<{ body: string }>(init).body });
		return Response.json({}, { status: 201 });
	});
	w.issues.push({ number: 9, title: "T", body: "", createdAt: new Date().toISOString(), state: "OPEN", comments: [waiting(9, {})] });
	assert.equal((await w.api("POST", "/repos/o/r/tasks/9/reply", { text: "Use blue." })).status, 200);
	assert.equal(w.dispatches[0]?.client_payload.via, "console");
	assert.deepEqual(posted, [{ path: "/repos/o/r/issues/9/comments", body: "james (in console): Use blue." }]);
});

/** A task asked in Linear, in workspace org2; the repository is connected to both workspaces. */
async function linearTask(t: TestContext, session: string | null) {
	const w = world();
	for (const org of ["org1", "org2"]) await saveWorkspace(w.env, org, null, { access_token: `tok-${org}` });
	w.env.DB.raw.exec("INSERT INTO links VALUES ('org1', 't1', '', 'o/r'), ('org2', 't2', '', 'o/r')");
	await saveOrigin(SYSTEM, w.env.DB, { integration: "linear", repo: "o/r", issue: 9, ref: "lin9", session, thread: null, account: "org2" });
	w.issues.push({ number: 9, title: "T", body: "", createdAt: new Date().toISOString(), state: "OPEN", comments: [waiting(9, { linear: "lin9", request: "URL: https://linear.app/x/issue/JOP-9/t" })] });
	const sent: { auth: string | null; input: unknown }[] = [];
	const linear = { down: false };
	mockFetch(t, (url, init) => {
		assert.equal(url, "https://api.linear.app/graphql");
		if (linear.down) return new Response("no", { status: 500 });
		sent.push({ auth: new Headers(init.headers).get("authorization"), input: sentJson<{ variables: { i: unknown } }>(init).variables.i });
		return Response.json({ data: { ok: true } });
	});
	return { ...w, sent, linear };
}

test("an answer in the console is posted to a Linear task's session, in the workspace it was asked in", async (t) => {
	const w = await linearTask(t, "sess9");
	assert.equal((await w.api("POST", "/repos/o/r/tasks/9/reply", { text: "Use blue." })).status, 200);
	assert.equal((await w.api("POST", "/repos/o/r/tasks/9/approve")).status, 200);
	assert.deepEqual(w.sent, [
		{ auth: "Bearer tok-org2", input: { agentSessionId: "sess9", content: { type: "thought", body: "james (in console): Use blue." } } },
		{ auth: "Bearer tok-org2", input: { agentSessionId: "sess9", content: { type: "thought", body: "james (in console): approved" } } },
	]);
});

test("without a session the answer is a comment on the Linear issue", async (t) => {
	const w = await linearTask(t, null);
	await w.api("POST", "/repos/o/r/tasks/9/reply", { text: "Use blue." });
	assert.deepEqual(w.sent.map((s) => s.input), [{ issueId: "lin9", body: "james (in console): Use blue." }]);
});

test("an answer still reaches the task when its origin can't be told: Linear is down, or was disconnected", async (t) => {
	const w = await linearTask(t, "sess9");
	w.linear.down = true;
	assert.equal((await w.api("POST", "/repos/o/r/tasks/9/reply", { text: "SECRET ONE" })).status, 200);
	w.linear.down = false;
	w.env.DB.raw.exec("DELETE FROM routes");
	assert.equal((await w.api("POST", "/repos/o/r/tasks/9/reply", { text: "SECRET TWO" })).status, 200);
	assert.equal(w.dispatches.length, 2);
	assert.equal(w.sent.length, 0, "a disconnected workspace gets nothing");
	const rows = w.rows("activity").filter((r) => r["kind"] === "error");
	assert.deepEqual(rows.map((r) => r["level"]), ["warn", "warn"]);
	assert.ok(!JSON.stringify(rows).includes("SECRET"));
});

// ---------- images ----------

test("an uploaded image is read back by those who see the repository, with its own type", async () => {
	const w = world();
	assert.deepEqual(await (await w.api("GET", "/repos/o/r/uploads")).json(), { enabled: true, maxBytes: MAX_IMAGE_BYTES, types: ["image/png", "image/jpeg", "image/gif", "image/webp"] });
	const { id, url } = await w.upload();
	assert.equal(url, `${HOST}/api/repos/o/r/uploads/${id}`);
	const r = await w.api("GET", `/repos/o/r/uploads/${id}`);
	assert.equal(r.headers.get("content-type"), "image/png");
	assert.equal(r.headers.get("x-content-type-options"), "nosniff");
	assert.match(r.headers.get("cache-control") ?? "", /private/);
	assert.deepEqual(new Uint8Array(await r.arrayBuffer()), PNG);
	assert.equal((await w.api("GET", `/repos/o/readonly/uploads/${id}`)).status, 404);
	assert.equal((await w.api("GET", `/repos/o/r/uploads/${crypto.randomUUID()}`)).status, 404);
	const out = await handleApi(new Request(url), w.env, w.fetchImpl, fakeAuth());
	assert.equal(out.status, 401, "never without signing in");
	// The same ID under another repository the user sees is not found either.
	w.env.DB.raw.exec("UPDATE uploads SET repo = 'o/else'");
	assert.equal((await w.api("GET", `/repos/o/r/uploads/${id}`)).status, 404);
});

test("an upload is refused when it isn't an image, is too large, is from another site, or there is no storage", async () => {
	const w = world();
	const post = (body: Uint8Array, headers = {}) => w.api("POST", "/repos/o/r/uploads", body, headers);
	assert.equal((await post(new TextEncoder().encode("<svg onload=alert(1)>"), { "content-type": "image/png" })).status, 415);
	const large = new Uint8Array(MAX_IMAGE_BYTES + 1);
	large.set(PNG);
	assert.equal((await post(large)).status, 413);
	assert.equal((await post(PNG, { origin: "https://evil.example" })).status, 403);
	assert.equal(w.bucket.objects.size + w.rows("uploads").length, 0);
	w.bucket.fail = "put";
	assert.equal((await post(PNG)).status, 500);
	assert.equal(w.rows("uploads").length, 0, "no row for an image that isn't there");
	delete w.env.TRACES;
	assert.equal((await post(PNG)).status, 501);
	assert.equal((await (await w.api("GET", "/repos/o/r/uploads")).json<{ enabled: boolean }>()).enabled, false);
});

test("imageType reads the bytes, and uploadsIn finds only this repository's images on this console", () => {
	const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
	assert.equal(imageType(bytes("\xff\xd8\xff\xe0")), "image/jpeg");
	assert.equal(imageType(bytes("GIF89a.")), "image/gif");
	assert.equal(imageType(bytes("RIFF0000WEBP")), "image/webp");
	assert.equal(imageType(bytes("RIFF0000WAVE")), null);
	assert.equal(imageType(new Uint8Array()), null);
	const id = crypto.randomUUID();
	const url = `${HOST}/api/repos/o/r/uploads/${id}`;
	assert.deepEqual(uploadsIn(`![a](${url}) again ${url}`, HOST, "O/R"), [{ id, url }]);
	for (const bad of [url.replace(HOST, "https://evil.example"), url.replace("/o/r/", "/o/x/"), url.replace("/api/", "/api/../api/x/")]) assert.deepEqual(uploadsIn(bad, HOST, "o/r"), [], bad);
});

test("pruning drops unused images after a day and the others after UPLOAD_RETENTION_DAYS", async () => {
	const w = world();
	const [unused, used] = [await w.upload(), await w.upload()];
	w.env.DB.raw.prepare("UPDATE uploads SET issue = 20 WHERE id = ?").run(used.id);
	const now = Date.now();
	assert.equal(await pruneUploads(w.env, SYSTEM, now), 0);
	assert.equal(await pruneUploads(w.env, SYSTEM, now + 2 * DAY), 1);
	assert.deepEqual(w.rows("uploads").map((r) => r["id"]), [used.id]);
	assert.ok(![...w.bucket.objects.keys()].some((k) => k.endsWith(unused.id)));
	w.env.UPLOAD_RETENTION_DAYS = "0";
	assert.equal(await pruneUploads(w.env, SYSTEM, now + 1000 * DAY), 0);
	delete w.env.UPLOAD_RETENTION_DAYS;
	w.bucket.fail = "delete";
	await assert.rejects(pruneUploads(w.env, SYSTEM, now + 91 * DAY));
	assert.equal(w.rows("uploads").length, 1, "the row stays while its object does");
	w.bucket.fail = null;
	assert.equal(await pruneUploads(w.env, SYSTEM, now + 91 * DAY), 1);
	assert.equal(w.bucket.objects.size, 0);
});

test("a run reads its own repository's images, and no other's", async (t) => {
	const w = world();
	const { url } = await w.upload();
	const { token, jwks } = fakeOidc(HOST);
	mockFetch(t, () => Response.json(jwks));
	const get = (at: string, repository = "o/r") =>
		relay.fetch(new Request(`${HOST}/runner/attachment?integration=console&url=${encodeURIComponent(at)}`, { headers: { authorization: `Bearer ${token({ repository })}` } }), w.env);
	const r = await get(url);
	assert.equal(r.status, 200);
	assert.deepEqual(new Uint8Array(await r.arrayBuffer()), PNG);
	assert.equal((await get(url, "o/other")).status, 400);
	assert.equal((await get(url.replace("/o/r/", "/o/other/"), "o/other")).status, 404);
});
