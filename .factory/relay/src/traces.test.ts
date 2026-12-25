// Run traces (specs/run-traces.md, Validation: Upload and access, Retention): the runner's uploads,
// the console's reads, the links to a trace, and the cron that deletes old ones.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { beforeEach, test } from "node:test";
import type { TestContext } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Span, TraceSpans } from "../../runner/schemas/trace.ts";
import type { TaskState } from "../../runner/schemas/state.ts";
import { writeState } from "../../runner/state.ts";
import { clearCache, handleApi } from "./api.ts";
import { consoleCookie } from "./console-session.ts";
import { runAccess, systemAccess } from "./data/access.ts";
import { deleteTraces, findTrace, saveTrace, setTranscript, spansOf } from "./data/traces.ts";
import { clearVisibleCache } from "./data/user-access.ts";
import relay from "./index.ts";
import { d1, fakeAuth, fakeCtx, fakeOidc, fakeR2, mockFetch, reply } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import { MAX_TRANSCRIPT_BYTES, pruneTraces, traceRetentionDays } from "./traces.ts";
import type { LinkedActivityView } from "./types/activity.ts";
import type { TaskDetail } from "./types/api.ts";
import type { FetchFn } from "./types/fetch.ts";
import type { TraceView } from "./types/traces.ts";
import { runWatchdog } from "./watchdog.ts";

const ORIGIN = "https://relay.example";
const KEY = "test-key";
const { token, jwks } = fakeOidc(ORIGIN);
const SYSTEM = systemAccess("test");
const T0 = Date.UTC(2026, 11, 20, 9, 0);
const DAY = 86_400_000;

beforeEach(() => {
	clearCache();
	clearVisibleCache();
});

function setup(t: TestContext, { bucket = true }: { bucket?: boolean } = {}) {
	const r2 = fakeR2();
	const env: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: KEY, ...(bucket && { TRACES: r2 }) };
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r'), (2, 'o/secret')");
	mockFetch(t, (url) => {
		assert.match(url, /\/\.well-known\/jwks$/, "nothing else is fetched");
		return Response.json(jwks);
	});
	return { env, r2, count: (table: string) => Number(env.DB.raw.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n) };
}

const span = (seq: number, over: Partial<Span> = {}): Span => ({
	seq, parent: seq === 0 ? null : 0, type: seq === 0 ? "stage" : "turn", name: `Span ${seq}`, ref: null, started_at: T0 + seq, duration_ms: 5, model: "opus",
	input_tokens: 1, cache_read_tokens: null, cache_write_tokens: 0, output_tokens: 2, cost_usd: 0.25, error: false, input_preview: "in", output_preview: "é \"quoted\"\n", lines: [seq, seq + 1], ...over,
});
const upload = (over: Partial<TraceSpans["trace"]> = {}, spans: Span[] = [span(0), span(1, { error: true }), span(2, { parent: 1, type: "tool", ref: "toolu_1", model: null, cost_usd: null })]): TraceSpans => ({
	trace: {
		id: randomUUID(), issue: 9, run_id: "from the body", stage: "implement", model: "opus", status: "ok", started_at: T0, duration_ms: 60_000,
		input_tokens: 3, cache_read_tokens: 4, cache_write_tokens: 5, output_tokens: 6, cost_usd: 1.5, other_cost_usd: 0.1, spans_dropped: 0, ...over,
	},
	spans,
});

const TRANSCRIPT = '{"type":"feanor.stage"}\n{"type":"assistant"}\n';
const gz = new Uint8Array(gzipSync(TRANSCRIPT));
const run = (over: Record<string, unknown> = {}) => token({ run_id: 77, ...over });
const post = (env: TestEnv, body: unknown, tok: string | null = run()) =>
	relay.fetch(new Request(`${ORIGIN}/runner/spans`, { method: "POST", headers: tok === null ? {} : { authorization: `Bearer ${tok}` }, body: typeof body === "string" ? body : JSON.stringify(body) }), env);
const put = (env: TestEnv, id: string, { tok = run(), body = gz, length = body.length, ctx }: { tok?: string; body?: Uint8Array<ArrayBuffer>; length?: number | null; ctx?: ExecutionContext } = {}) =>
	relay.fetch(
		new Request(`${ORIGIN}/runner/transcript?trace=${id}`, { method: "PUT", headers: { authorization: `Bearer ${tok}`, ...(length !== null && { "content-length": String(length) }) }, body }),
		env,
		ctx,
	);

const state: TaskState = { issue: 9, next: "implement", waiting: "implement", request: "author: james", thread: [], outputs: {}, runs: [] };
/** GitHub for the console: the user can push to o/r but not to o/secret, and o/r has task #9. */
const github: FetchFn = async (url) => {
	if (url.endsWith("/repos/o/r")) return reply({ permissions: { push: true } });
	if (url.endsWith("/repos/o/secret")) return reply({ permissions: { pull: true, push: false } });
	if (url.endsWith("/graphql"))
		return reply({ data: { repository: { issues: { nodes: [{ number: 9, title: "T", url: "u", updatedAt: "2026-12-20T10:00:00Z", comments: { nodes: [{ databaseId: 1, body: writeState(state) }] } }] } } } });
	if (url.includes("/actions/runs")) return reply({ workflow_runs: [] });
	return reply({ message: "Not Found" }, false, 404);
};
const cookie = (await consoleCookie({ DB: d1(), TOKEN_ENCRYPTION_KEY: KEY }, { login: "james", id: 1, token: "user-token" })).split(";")[0] ?? "";
const get = (env: TestEnv, path: string, signedIn = true) => handleApi(new Request(`${ORIGIN}/api/${path}`, { headers: signedIn ? { cookie } : {} }), env, github, fakeAuth());

// ---------- upload and read ----------

test("a trace is uploaded in two requests, and the console reads it back", async (t) => {
	const { env, r2 } = setup(t);
	const body = upload();
	const id = body.trace.id;
	const r = await post(env, body, run({ repository: "O/R" }));
	assert.equal(r.status, 200);
	assert.deepEqual(await r.json(), { transcript: "wanted" });
	const other = upload({ stage: "handoff", started_at: T0 + 90_000 });
	await post(env, other);
	await post(env, upload({ stage: "triage" }), run({ run_id: 76 }));

	const view = async () => (await get(env, `repos/O/r/traces/${id}`)).json<TraceView>();
	assert.equal((await view()).trace.transcript_bytes, null);
	assert.equal((await get(env, `repos/o/r/traces/${id}/transcript`)).status, 404, "not there yet");
	assert.deepEqual(r2.calls, []);

	assert.equal((await put(env, id)).status, 200);
	assert.deepEqual([...r2.objects.keys()], [`traces/o/r/${id}.jsonl.gz`]);
	const { trace, spans, run: rest } = await view();
	// The run is the token's, not the body's, and so is the repository.
	assert.deepEqual(trace, { ...body.trace, repo: "o/r", run_id: "77", run_url: "https://github.com/o/r/actions/runs/77", transcript_bytes: gz.length });
	assert.deepEqual(spans, body.spans);
	assert.deepEqual(rest.map((x) => [x.id, x.stage, x.run_url]), [[other.trace.id, "handoff", "https://github.com/o/r/actions/runs/77"]]);

	const file = await get(env, `repos/o/r/traces/${id}/transcript`);
	assert.equal(file.status, 200);
	assert.equal(gunzipSync(await file.arrayBuffer()).toString(), TRANSCRIPT);
	assert.deepEqual(
		["content-encoding", "cache-control", "x-content-type-options"].map((h) => file.headers.get(h)),
		["gzip", "private", "nosniff"],
	);
});

test("5,000 spans are stored whole, in several inserts", async (t) => {
	const { env, count } = setup(t);
	const many = Array.from({ length: 5000 }, (_, i) => span(i, { input_preview: "漢".repeat(200), output_preview: "\u0001".repeat(200) }));
	const body = upload({}, many);
	assert.equal((await post(env, body)).status, 200);
	assert.equal(count("spans"), 5000);
	assert.deepEqual(await spansOf(SYSTEM, env.DB, "o/r", body.trace.id), many);
	assert.equal((await post(env, upload({}, [...many, span(5000)]))).status, 400);
});

test("another repository's trace is a 404, for the console and for a run, and R2 isn't touched", async (t) => {
	const { env, r2, count } = setup(t);
	const secret = upload();
	const id = secret.trace.id;
	const theirs = run({ repository: "o/secret" });
	assert.equal((await post(env, secret, theirs)).status, 200);
	assert.equal((await put(env, id, { tok: theirs })).status, 200);
	r2.calls.length = 0;

	const nowhere = await get(env, `repos/o/r/traces/${randomUUID()}`);
	// Through the repository the user can't see, and through the one they can: the same answer as no trace at all.
	for (const path of [`repos/o/secret/traces/${id}`, `repos/o/r/traces/${id}`])
		for (const p of [path, `${path}/transcript`]) {
			const r = await get(env, p);
			assert.equal(r.status, 404, p);
			assert.deepEqual(await r.json(), { error: "Not found." });
		}
	assert.equal(nowhere.status, 404);
	assert.equal((await get(env, `repos/o/r/traces/${id}`, false)).status, 401);

	// A run of o/r can neither add to it, replace it nor learn that it exists.
	assert.equal((await put(env, id)).status, 404);
	assert.equal((await post(env, upload({ id, stage: "mine" }))).status, 404);
	assert.deepEqual(r2.calls, []);
	assert.equal(count("traces"), 1);
	assert.equal((await findTrace(SYSTEM, env.DB, "o/secret", id))?.stage, "implement");

	// The data layer itself, whatever a route asks for.
	const mine = runAccess({ repo: "o/r", runId: "77" });
	assert.equal(await findTrace(mine, env.DB, "o/secret", id), null);
	assert.deepEqual(await spansOf(mine, env.DB, "o/secret", id), []);
	assert.equal(await setTranscript(mine, env.DB, "o/secret", id, 1), false);
	await deleteTraces(mine, env.DB, [id]);
	await assert.rejects(saveTrace(mine, env.DB, "o/secret", "1", upload(), T0), { status: 404 });
	assert.deepEqual([count("traces"), count("spans")], [1, 3]);
});

test("a second write is refused, and leaves the first as it was", async (t) => {
	const { env, r2, count } = setup(t);
	const body = upload();
	const id = body.trace.id;
	await post(env, body);
	const again = await post(env, upload({ id, stage: "other" }, [span(0)]));
	assert.equal(again.status, 409);
	assert.deepEqual(await again.json(), { transcript: "wanted" }, "the first upload's transcript never came");
	assert.equal((await findTrace(SYSTEM, env.DB, "o/r", id))?.stage, "implement");
	assert.equal(count("spans"), 3);

	assert.equal((await put(env, id)).status, 200);
	assert.equal((await put(env, id, { body: new Uint8Array(gzipSync("other")) })).status, 409);
	assert.deepEqual(r2.objects.get(`traces/o/r/${id}.jsonl.gz`), gz);
	assert.deepEqual(await (await post(env, body)).json(), { transcript: "stored" });
});

test("an upload that reached R2 but not its row is finished by the next one, without replacing it", async (t) => {
	const { env, r2 } = setup(t);
	const body = upload();
	await post(env, body);
	const key = `traces/o/r/${body.trace.id}.jsonl.gz`;
	r2.objects.set(key, gz);
	assert.equal((await put(env, body.trace.id, { body: new Uint8Array(gzipSync("other")) })).status, 409);
	assert.deepEqual(r2.objects.get(key), gz);
	assert.equal((await findTrace(SYSTEM, env.DB, "o/r", body.trace.id))?.transcript_bytes, gz.length);
});

test("a trace deleted while its transcript uploads leaves no object behind", async (t) => {
	const { env, r2 } = setup(t);
	const body = upload();
	await post(env, body);
	const original = r2.put.bind(r2);
	t.mock.method(r2, "put", async (key: string, value: ReadableStream) => {
		const done = await original(key, value);
		await deleteTraces(SYSTEM, env.DB, [body.trace.id]);
		return done;
	});
	assert.equal((await put(env, body.trace.id)).status, 404);
	assert.equal(r2.objects.size, 0);
});

test("a relay without a bucket stores spans and previews, and says so", async (t) => {
	const { env } = setup(t, { bucket: false });
	const body = upload();
	assert.deepEqual(await (await post(env, body)).json(), { transcript: "no-bucket" });
	assert.equal((await put(env, body.trace.id)).status, 501);
	const view = await (await get(env, `repos/o/r/traces/${body.trace.id}`)).json<TraceView>();
	assert.equal(view.trace.transcript_bytes, null);
	assert.equal(view.spans[0]?.input_preview, "in");
	const none = await get(env, `repos/o/r/traces/${body.trace.id}/transcript`);
	assert.equal(none.status, 404);
	assert.match((await none.json<{ error: string }>()).error, /isn't stored/);
});

test("the upload routes refuse a bad token, the wrong method, a repository without the App, and bad bodies", async (t) => {
	const { env, r2, count } = setup(t);
	const body = upload();
	assert.equal((await post(env, body, null)).status, 401);
	assert.equal((await put(env, body.trace.id, { tok: "junk" })).status, 401);
	assert.equal((await post(env, body, run({ job_workflow_ref: "o/r/.github/workflows/x.yml@refs/heads/main" }))).status, 403);
	assert.equal((await post(env, body, run({ repository: "o/none" }))).status, 403);
	for (const method of ["GET", "POST"]) assert.equal((await relay.fetch(new Request(`${ORIGIN}/runner/transcript`, { method }), env)).status, 405);
	const bad = [
		"{oops", {}, upload({ id: "1" }), upload({ issue: 0 }), upload({ stage: "" }), upload({ cost_usd: -1 }), upload({}, []),
		upload({}, [span(0), span(2)]), upload({}, [span(0), span(1, { parent: 1 })]), upload({}, [span(0), span(1, { parent: null })]), upload({}, [span(0, { input_preview: "x".repeat(201) })]),
	];
	for (const b of bad) assert.equal((await post(env, b)).status, 400, JSON.stringify(b).slice(0, 100));
	assert.equal(count("traces"), 0);

	await post(env, body);
	assert.equal((await put(env, body.trace.id, { length: null })).status, 411);
	assert.equal((await put(env, body.trace.id, { length: MAX_TRANSCRIPT_BYTES + 1 })).status, 413);
	assert.deepEqual(r2.calls, []);
});

test("a failed R2 write is a 502 and an activity row, and can be tried again", async (t) => {
	const { env, r2 } = setup(t);
	const body = upload();
	await post(env, body);
	r2.fail = "put";
	const ctx = fakeCtx();
	assert.equal((await put(env, body.trace.id, { ctx })).status, 502);
	await ctx.settled();
	assert.deepEqual({ ...env.DB.raw.prepare("SELECT level, kind, repo, issue, run_id, stage FROM activity").get() }, { level: "error", kind: "error", repo: "o/r", issue: 9, run_id: "77", stage: "implement" });
	r2.fail = null;
	assert.equal((await put(env, body.trace.id)).status, 200);
});

// ---------- links ----------

test("the task detail gives each step its trace, and lists the traces that were cut off", async (t) => {
	const { env } = setup(t);
	const now = Date.now();
	const step = (id: string | null, daysAgo: number, stage = "implement") =>
		env.DB.raw
			.prepare("INSERT INTO steps (repo, issue, stage, run_url, preset, worker, model, cost_usd, started_at, duration_ms, result, trace_id) VALUES ('o/r', 9, ?, 'u', 'p', 'w', 'm', 1, ?, 1, 'wait', ?)")
			.run(stage, new Date(now - daysAgo * DAY).toISOString(), id);
	const stored = upload();
	const cut = upload({ status: "interrupted", stage: "spec" });
	await post(env, stored);
	await post(env, cut);
	await post(env, upload({ status: "interrupted", issue: 8 }));
	const secret = upload();
	await post(env, secret, run({ repository: "o/secret" }));
	const [gone, failed] = [randomUUID(), randomUUID()];
	step(null, 50);
	step(gone, 40);
	step(failed, 2);
	step(secret.trace.id, 1.5);
	step(stored.trace.id, 1);
	const detail = async () => (await get(env, "repos/o/r/tasks/9")).json<TaskDetail>();
	const d = await detail();
	assert.deepEqual(d.steps.map((s) => s.trace), [
		{ id: null, status: "missing" },
		{ id: gone, status: "expired" },
		{ id: failed, status: "missing" },
		{ id: secret.trace.id, status: "missing" },
		{ id: stored.trace.id, status: "stored" },
	]);
	assert.ok(d.steps.every((s) => !("trace_id" in s)));
	assert.deepEqual(d.interruptedTraces, [
		{ id: cut.trace.id, issue: 9, run_id: "77", stage: "spec", model: "opus", status: "interrupted", started_at: T0, duration_ms: 60_000, cost_usd: 1.5, run_url: "https://github.com/o/r/actions/runs/77" },
	]);
	// With no retention nothing expires.
	env.TRACE_RETENTION_DAYS = "0";
	assert.equal((await detail()).steps[1]?.trace.status, "missing");
});

test("/api/activity links a finished stage to the latest trace of its run and stage that started before it", async (t) => {
	const { env } = setup(t);
	const first = upload({ started_at: T0 });
	const second = upload({ started_at: T0 + 1000 });
	const elsewhere = upload({ started_at: T0 });
	await post(env, first);
	await post(env, second);
	await post(env, upload({ started_at: T0, stage: "spec" }), run({ run_id: 78 }));
	await post(env, elsewhere, run({ repository: "o/secret" }));
	const add = (id: string, at: number, kind: string, stage: string, runId: string) =>
		env.DB.raw.exec(`INSERT INTO activity (id, at, level, source, kind, outcome, repo, issue, run_id, stage, message) VALUES ('${id}', ${at}, 'info', 'runner', '${kind}', 'ok', 'o/r', 9, '${runId}', '${stage}', 'm')`);
	add("a", T0 + 500, "stage.finished", "implement", "77");
	add("b", T0 + 2000, "stage.finished", "implement", "77");
	add("c", T0 + 2001, "stage.started", "implement", "77");
	add("d", T0 + 2002, "stage.finished", "spec", "77");
	add("e", T0 - 1, "stage.finished", "implement", "77");
	const { data } = await (await get(env, "activity")).json<{ data: LinkedActivityView[] }>();
	assert.deepEqual(Object.fromEntries(data.map((r) => [r.id, r.links.trace])), { a: first.trace.id, b: second.trace.id, c: null, d: null, e: null });
});

// ---------- retention ----------

/** A relay with one trace stored `ages[i]` days before T0 each, all with transcripts. */
async function aged(t: TestContext, ages: number[], days?: string) {
	const s = setup(t);
	if (days !== undefined) s.env.TRACE_RETENTION_DAYS = days;
	const ids: string[] = [];
	for (const age of ages) {
		const body = upload();
		ids.push(body.trace.id);
		await saveTrace(SYSTEM, s.env.DB, "o/r", "77", body, T0 - age * DAY);
		await put(s.env, body.trace.id);
	}
	s.env.DB.raw.exec("INSERT INTO steps (repo, issue, stage, run_url, preset, worker, model, cost_usd, started_at, duration_ms, result) VALUES ('o/r', 9, 's', 'u', 'p', 'w', 'm', 1, '2026-01-01T00:00:00Z', 1, 'end')");
	const pass = async (now = T0) => {
		const ctx = fakeCtx();
		const r = await runWatchdog(s.env, SYSTEM, ctx, { now, registry: new Map(), runConclusion: async () => "success" });
		await ctx.settled();
		return r;
	};
	return { ...s, ids, pass, left: () => [s.count("traces"), s.count("spans"), s.r2.objects.size] };
}

test("retention: the cron empties both stores of old traces, by default after 30 days, and 0 keeps everything", async (t) => {
	assert.deepEqual([undefined, "", "7", "0", "soon", "-1"].map((v) => traceRetentionDays(v === undefined ? {} : { TRACE_RETENTION_DAYS: v })), [30, 30, 7, 0, 30, 30]);
	for (const [days, kept] of [[undefined, 2], ["7", 1], ["0", 3]] as const) {
		const w = await aged(t, [40, 10, 1], days);
		// The activity log's own retention doesn't matter to traces.
		w.env.ACTIVITY_RETENTION_DAYS = days === "0" ? "1" : "0";
		assert.equal((await w.pass()).traces, 3 - kept);
		assert.deepEqual(w.left(), [kept, kept * 3, kept], `retention ${days ?? "default"}`);
		assert.equal(w.count("steps"), 1, "steps stay");
		t.mock.restoreAll();
	}
});

test("retention: a failed R2 delete keeps the rows, and the next pass finishes it", async (t) => {
	const w = await aged(t, [40, 1]);
	w.r2.fail = "delete";
	assert.equal((await w.pass()).traces, 0);
	assert.deepEqual(w.left(), [2, 6, 2]);
	assert.match(String(w.env.DB.raw.prepare("SELECT message FROM activity").get()?.message), /couldn't delete old traces/);
	w.r2.fail = null;
	assert.equal((await w.pass(T0 + 5 * 60_000)).traces, 1);
	assert.deepEqual(w.left(), [1, 3, 1]);
});

test("retention: a failed D1 delete keeps all the trace's rows, and the next pass finishes it", async (t) => {
	const w = await aged(t, [40, 1]);
	// Fails on the second statement, so the first one has to be undone.
	w.env.DB.raw.exec("CREATE TRIGGER broken BEFORE DELETE ON traces BEGIN SELECT RAISE(ABORT, 'D1 is down'); END");
	assert.equal((await w.pass()).traces, 0);
	assert.deepEqual(w.left(), [2, 6, 1], "the object went first");
	w.env.DB.raw.exec("DROP TRIGGER broken");
	assert.equal((await w.pass(T0 + 5 * 60_000)).traces, 1);
	assert.deepEqual(w.left(), [1, 3, 1]);
});

test("retention: 500 a pass; a failed activity prune doesn't stop it; without the bucket, only traces with no transcript go", async (t) => {
	const w = await aged(t, [40]);
	for (let i = 0; i < 501; i++) await saveTrace(SYSTEM, w.env.DB, "o/r", "77", upload({}, [span(0)]), T0 - 50 * DAY);
	w.env.DB.raw.exec("INSERT INTO activity (id, at, level, source, kind, outcome, message) VALUES ('x', 1, 'info', 'relay', 'error', 'ok', 'm')");
	w.env.DB.raw.exec("CREATE TRIGGER broken BEFORE DELETE ON activity BEGIN SELECT RAISE(ABORT, 'no'); END");
	assert.equal((await w.pass()).traces, 500);
	const { TRACES, ...bare } = w.env;
	assert.ok(TRACES);
	assert.equal(await pruneTraces(bare, SYSTEM, T0), 1);
	assert.equal(await pruneTraces(bare, SYSTEM, T0), 0);
	assert.deepEqual(w.left(), [1, 3, 1], "its row is the only way to its object");
	assert.equal((await w.pass()).traces, 1);
	assert.deepEqual(w.left(), [0, 0, 0]);
});
