// End to end: the runner's own `main` in a dry run (no GitHub, no relay) with a fake `claude`, then
// the workflow's final step, checking what lands in the artifact folder.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { formsOf } from "./redact.ts";
import { TraceSpans as TraceSpansSchema } from "./schemas/trace.ts";
import { claudeEnv, heldTokens, holdToken, listenTelemetry, readLines, traceDir, traceFiles, writeHeader } from "./trace-capture.ts";
import { finishTrace, finishUnfinished } from "./trace-upload.ts";
import type { TraceHeader, TraceSpans } from "./schemas/trace.ts";
import type { Env } from "./types/io.ts";

const SECRETS = {
	GH_TOKEN: "gh-workflow-token-Kq8Zt3Wn5Rb7",
	CLAUDE_CODE_OAUTH_TOKEN: "claude-oauth-Vx2Lp9Ds4Hj6",
	ANTHROPIC_API_KEY: "anthropic-key-Mc1Bf8Gy3Tn5",
	ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc-request-Pw6Xr2Jk9Qv4",
	ACTIONS_RUNTIME_TOKEN: "runtime-Hs7Ld3Fz5Nb8Wc1",
	DEPLOY_PASSWORD: 'p@ss "quoted" / wörd+1',
	SIGNING_PRIVATE_PEM: "first line of the pem\nsecond line of the pem",
};
const EARLIER = "app-token-from-an-hour-ago-Ty4Ub";

/** A job: its folders, its environment, and a `claude` that is the Node script `body`. */
function job(body: string, secrets: Record<string, string> = SECRETS) {
	const root = mkdtempSync(join(tmpdir(), "feanor-job-"));
	const env: Env = {
		PATH: process.env.PATH, HOME: root, RUNNER_TEMP: join(root, "temp"), FACTORY_ARTIFACTS: join(root, "temp/factory-artifacts"), GITHUB_WORKSPACE: root,
		GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "42", GITHUB_EVENT_NAME: "issues", GITHUB_EVENT_PATH: join(root, "event.json"),
		FACTORY_DRY_RUN: "1", FACTORY_CLAUDE_BIN: join(root, "claude"), ...secrets,
	};
	mkdirSync(join(root, ".factory"));
	mkdirSync(join(root, "temp"));
	writeFileSync(join(root, ".factory/factory.yaml"), "name: x\nrepositories: []\nblueprint: { preset: bare }\n");
	writeFileSync(join(root, "event.json"), JSON.stringify({ action: "labeled", label: { name: "factory" }, issue: { number: 7, title: "t", body: `Use ${secrets.GH_TOKEN ?? "it"}`, html_url: "https://github.com/o/r/issues/7", user: { login: "u" } } }));
	writeFileSync(join(root, "claude"), `#!${process.execPath}\n${body}`);
	chmodSync(join(root, "claude"), 0o755);
	const node = (file: string) => spawn(process.execPath, [join(import.meta.dirname, file)], { cwd: root, env });
	return { root, env, folder: join(root, "temp/factory-artifacts/transcripts"), traces: join(root, "temp/feanor-traces"), node };
}

const finished = (child: ChildProcess): Promise<{ code: number | null; out: string }> =>
	new Promise((resolve) => {
		let out = "";
		child.stdout?.on("data", (c) => (out += String(c)));
		child.stderr?.on("data", (c) => (out += String(c)));
		child.once("close", (code) => resolve({ code, out }));
	});

/** What a fake `claude` needs: lines on stdout, and a result that ends the blueprint. */
const FAKE = `
const at = () => new Date().toISOString();
const line = (o) => console.log(JSON.stringify({ timestamp: at(), ...o }));
const say = (id, text) => line({ type: "assistant", parent_tool_use_id: null, request_id: "r" + id, message: { id, model: "m", content: [{ type: "text", text }], usage: { input_tokens: 3 } } });
const end = () => line({ type: "result", result: "ok\\n\`\`\`json\\n" + JSON.stringify({ outputs: {}, next: "end", message: "Done." }) + "\\n\`\`\`", total_cost_usd: 0.5, is_error: false });
`;

const spansIn = (folder: string): TraceSpans => {
	const f = readdirSync(folder).find((n) => n.endsWith(".spans.json")) ?? assert.fail("no spans file");
	// The file under test, as this runner wrote it.
	return JSON.parse(readFileSync(join(folder, f), "utf8")) as TraceSpans;
};

test("a claude that prints every secret, in every form: none is in the transcript or the spans", async () => {
	const all = [...Object.entries(SECRETS), ["EARLIER", EARLIER] as const];
	const forms = all.flatMap(([, v]) => [...formsOf(v), Buffer.from(`x-access-token:${v}`).toString("base64"), v.slice(0, 18), ...v.split("\n")]);
	const j = job(`${FAKE}
const forms = ${JSON.stringify(forms)};
for (const [i, f] of forms.entries()) { say("m" + i, "it is " + f + " here"); line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: f }] }, [f]: f }); }
say("env", JSON.stringify(process.env));
say("long", "x".repeat(190) + process.env.GH_TOKEN);
console.log("not json " + process.env.GH_TOKEN);
end();`);
	// A token the job held before the one it has now, as ensureAppToken saves it.
	mkdirSync(j.traces);
	writeFileSync(join(j.traces, "held-tokens"), `${EARLIER}\n`);
	const { code, out } = await finished(j.node("run-stage.ts"));
	assert.equal(code, 0, out);
	assert.doesNotMatch(out, /not kept/);
	const files = readdirSync(j.folder);
	assert.deepEqual(files.map((f) => f.replace(/\.[0-9a-f-]{36}/, "")).sort(), ["bare.jsonl", "bare.spans.json"]);
	for (const f of files) {
		const text = readFileSync(join(j.folder, f), "utf8");
		for (const form of forms) assert.ok(!text.includes(form), `${f} holds ${form}`);
		assert.match(text, /\[redacted:GH_TOKEN\]/);
		assert.match(text, /\[redacted:GITHUB_APP_TOKEN\]/);
	}
	const transcript = readFileSync(join(j.folder, files.find((f) => f.endsWith(".jsonl")) ?? ""), "utf8");
	assert.match(transcript, /^\{"type":"feanor\.stage","stage":"bare","worker":"bare","model":"opus"/);
	assert.match(transcript, /"type":"feanor\.invalid_line"/);
	// claude isn't told where the artifact is.
	assert.ok(!transcript.includes("FACTORY_ARTIFACTS"));
	assert.equal(spansIn(j.folder).trace.status, "ok");
	// The unredacted files are gone.
	assert.deepEqual(readdirSync(j.traces), ["held-tokens"]);
});

test("a value that redaction misses stops everything: nothing is written, and the log names the stage only", async () => {
	// This value spans two strings, each too short to count as the value cut short, so redaction,
	// which reads one string at a time, can't see it. The finished file holds it whole.
	const missed = 'qwertzui","asdfghjk';
	const j = job(`${FAKE}line({ type: "system", parts: ["qwertzui", "asdfghjk"] }); end();`, { ODD_SECRET: missed });
	const { code, out } = await finished(j.node("run-stage.ts"));
	assert.equal(code, 0, out);
	assert.match(out, /::warning::The trace of stage bare was not kept: the value of ODD_SECRET was still in it/);
	assert.ok(!out.includes("qwertzui"));
	assert.equal(existsSync(j.folder), false);
	assert.deepEqual(readdirSync(j.traces), []);
});

test("a stage cut off by a signal: claude ends too, and the final step keeps its trace as interrupted", async () => {
	const j = job(`${FAKE}
say("a", "I have started with " + process.env.GH_TOKEN);
require("node:fs").writeFileSync(process.env.HOME + "/pid", String(process.pid));
process.on("SIGTERM", () => {}); // One that doesn't stop when asked.
setInterval(() => say("b", "still going"), 100);`);
	const runner = j.node("run-stage.ts");
	const ended = finished(runner);
	for (const until = Date.now() + 15_000; Date.now() < until && !existsSync(join(j.root, "pid")); ) await new Promise((r) => setTimeout(r, 50));
	runner.kill("SIGINT");
	assert.equal((await ended).code, 130);
	const pid = Number(readFileSync(join(j.root, "pid"), "utf8"));
	assert.throws(() => process.kill(pid, 0), "claude is gone");
	assert.equal(existsSync(j.folder), false, "nothing unredacted reached the artifact");

	const { code, out } = await finished(j.node("trace-upload.ts"));
	assert.equal(code, 0, out);
	assert.match(out, /Stage bare was cut off/);
	const { trace, spans } = spansIn(j.folder);
	assert.equal(trace.status, "interrupted");
	assert.equal(trace.issue, 7);
	assert.equal(spans[1]?.output_preview, "I have started with [redacted:GH_TOKEN]");
	assert.equal(existsSync(j.traces), false);
});

test("a killed runner: the final step ends the claude it left running", async () => {
	const j = job(`${FAKE}say("a", "started"); require("node:fs").writeFileSync(process.env.HOME + "/pid", String(process.pid)); setInterval(() => say("b", "still going"), 100);`);
	const runner = j.node("run-stage.ts");
	const ended = finished(runner);
	for (const until = Date.now() + 15_000; Date.now() < until && !existsSync(join(j.root, "pid")); ) await new Promise((r) => setTimeout(r, 50));
	runner.kill("SIGKILL");
	runner.stderr.destroy(); // The orphan still holds it.
	await ended;
	const pid = Number(readFileSync(join(j.root, "pid"), "utf8"));
	process.kill(pid, 0); // Still running.
	assert.equal((await finished(j.node("trace-upload.ts"))).code, 0);
	const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
	assert.ok(state === "" || state.startsWith("Z"), `claude is ${state}`);
	assert.equal(spansIn(j.folder).trace.status, "interrupted");
});

const trace = (dir: string, over: Partial<TraceHeader> = {}): string => {
	const id = randomUUID();
	writeHeader(dir, { id, issue: 7, run_id: "42", stage: "a/b c", model: "m", started_at: 1, ended_at: 2, status: "ok", images: false, ...over });
	return id;
};

test("traces.images decides whether an image is in the artifact", async () => {
	const image = readFileSync(join(import.meta.dirname, "fixtures/transcript-real.jsonl"), "utf8");
	for (const images of [false, true]) {
		const root = mkdtempSync(join(tmpdir(), "feanor-images-"));
		const id = trace(root, { images });
		writeFileSync(traceFiles(root, id).transcript, image);
		assert.equal(await finishTrace(root, id, { env: { FACTORY_ARTIFACTS: join(root, "out") } }), true);
		// A stage's name is safe in a file name.
		const text = readFileSync(join(root, "out/transcripts", `a_b_c.${id}.jsonl`), "utf8");
		assert.equal(text.includes("iVBORw0KGgo"), images);
		assert.equal(text.includes("[removed: image/png, 70 bytes]"), !images);
	}
});

test("without an artifact folder nothing is written, and a broken header is only a warning", async () => {
	const root = mkdtempSync(join(tmpdir(), "feanor-none-"));
	const logs: string[] = [];
	const log = (l: string) => void logs.push(l);
	assert.equal(await finishTrace(root, trace(root), { env: {}, log }), false);
	assert.deepEqual(logs, []);
	const id = randomUUID();
	writeFileSync(traceFiles(root, id).header, "{ secret stuff");
	assert.equal(await finishTrace(root, id, { env: { FACTORY_ARTIFACTS: root }, log }), false);
	assert.deepEqual(logs, ["::warning::The trace of stage unknown was not kept: SyntaxError while redacting it."]);
	assert.deepEqual(readdirSync(root), []);
});

test("claude's environment has the telemetry settings, no content options and no artifact folder", () => {
	const env = claudeEnv({ FACTORY_ARTIFACTS: "/a", OTEL_LOG_USER_PROMPTS: "1", OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://x", KEPT: "1" }, "http://127.0.0.1:1");
	assert.deepEqual(env, {
		KEPT: "1", CLAUDE_CODE_ENABLE_TELEMETRY: "1", OTEL_LOGS_EXPORTER: "otlp", OTEL_EXPORTER_OTLP_PROTOCOL: "http/json", OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1", OTEL_LOGS_EXPORT_INTERVAL: "1000",
	});
	assert.deepEqual(claudeEnv({ KEPT: "1" }, null), { KEPT: "1" });
	// So a worker that runs this runner's tests captures into a folder of its own.
	assert.ok(!traceDir({ RUNNER_TEMP: "/runner-temp" }).startsWith("/runner-temp"));
});

test("the telemetry listener keeps api_request events, and outlives a bad body", async () => {
	const root = mkdtempSync(join(tmpdir(), "feanor-otlp-"));
	const file = join(root, "events");
	const logs: string[] = [];
	const t = await listenTelemetry(file, (l) => void logs.push(l));
	const post = (path: string, body: string) => fetch(`${t.url}${path}`, { method: "POST", body });
	assert.equal((await post("/v1/logs", "{")).status, 200);
	const bodies: unknown = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/telemetry-subagents.json"), "utf8"));
	assert.ok(Array.isArray(bodies));
	for (const b of bodies) await post("/v1/logs", JSON.stringify(b));
	await post("/v1/metrics", "{}");
	t.close();
	assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 12);
	assert.equal(logs.length, 1);
});

test("held tokens are saved for the final step, and lines are read whole", async () => {
	const root = mkdtempSync(join(tmpdir(), "feanor-held-"));
	const env = { RUNNER_TEMP: root, FACTORY_ARTIFACTS: join(root, "a") };
	holdToken("token-one-1", env);
	holdToken("token-two-2", env);
	holdToken("token-one-1", env);
	const file = join(root, "feanor-traces/held-tokens");
	assert.equal(readFileSync(file, "utf8"), "token-one-1\ntoken-two-2\n");
	assert.ok(heldTokens(join(root, "feanor-traces")).includes("token-two-2"));
	// U+2028 is valid inside a JSON string, and isn't the end of a line.
	const lines = [JSON.stringify("a\u2028b"), "x".repeat(200_000), "é"];
	writeFileSync(join(root, "lines"), `${lines[0]}\n\n${lines[1]}\n${lines[2]}`);
	const read: string[] = [];
	for await (const l of readLines(join(root, "lines"))) read.push(l);
	assert.deepEqual(read, lines);
});

// ---------- upload ----------

/** What the fake relay received, and how it answers: a status, a hang, or the real answer. */
interface FakeRelay {
	calls: string[];
	spans: TraceSpans[];
	transcripts: Buffer[];
	answer: { spans?: number | "hang"; transcript?: number | "hang"; wants?: string };
}

/** An uploader's options: a relay behind a fake `fetch`, and a folder for the artifact. */
function relay(root: string, answer: FakeRelay["answer"] = {}) {
	const got: FakeRelay = { calls: [], spans: [], transcripts: [], answer };
	const logs: string[] = [];
	const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
		const u = new URL(url);
		if (u.host === "token.example") return Response.json({ value: "jwt" });
		assert.equal(new Headers(init?.headers).get("authorization"), "Bearer jwt");
		got.calls.push(`${init?.method} ${u.pathname}`);
		const isSpans = u.pathname === "/runner/spans";
		const how = isSpans ? got.answer.spans : got.answer.transcript;
		if (how === "hang")
			return new Promise((_, reject) => {
				const open = setInterval(() => {}, 1000); // As an open socket would, keeps the process alive.
				init?.signal?.addEventListener("abort", () => {
					clearInterval(open);
					reject(init.signal?.reason);
				});
			});
		if (typeof how === "number" && how !== 409) return new Response("no", { status: how });
		const body = Buffer.from(await new Response(init?.body).arrayBuffer());
		if (!isSpans) {
			assert.equal(u.searchParams.get("trace"), got.spans.at(-1)?.trace.id);
			got.transcripts.push(body);
			return new Response("ok", { status: how ?? 200 });
		}
		// The relay checks the body with this schema.
		got.spans.push(TraceSpansSchema.parse(JSON.parse(body.toString())));
		return Response.json({ transcript: got.answer.wants ?? "wanted" }, { status: how ?? 200 });
	};
	const env: Env = { FACTORY_ARTIFACTS: join(root, "out"), FEANOR_RELAY_URL: "https://r.example", ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.example/", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token" };
	const artifact = () => (existsSync(join(root, "out/transcripts")) ? readdirSync(join(root, "out/transcripts")) : []);
	return { got, logs, artifact, options: { env, fetchFn, log: (l: string) => void logs.push(l), retryDelayMs: 0, timeoutMs: 50 } };
}

/** A captured trace of the real transcript in fixtures/. */
function captured(root: string, over: Partial<TraceHeader> = {}): string {
	const id = trace(root, { stage: "implement", started_at: Date.UTC(2026, 11, 22), ...over });
	writeFileSync(traceFiles(root, id).transcript, readFileSync(join(import.meta.dirname, "fixtures/transcript-real.jsonl")));
	return id;
}
const temp = () => mkdtempSync(join(tmpdir(), "feanor-upload-"));

test("once the relay has the trace, nothing of it is left in the artifact or the trace folder", async () => {
	const root = temp();
	const r = relay(root);
	const id = captured(root);
	assert.equal(await finishTrace(root, id, r.options), true);
	assert.deepEqual(r.got.calls, ["POST /runner/spans", "PUT /runner/transcript"]);
	assert.equal(r.got.spans[0]?.trace.id, id);
	assert.match(gunzipSync(r.got.transcripts[0] ?? "").toString(), /^\{"type":"system"/);
	assert.deepEqual(r.artifact(), []);
	assert.equal(existsSync(traceFiles(root, id).header), false);
	assert.deepEqual(r.logs, []);
});

test("a relay without a bucket gets the spans, and the redacted copy stays in the artifact", async () => {
	const root = temp();
	const r = relay(root, { wants: "no-bucket" });
	const id = captured(root);
	assert.equal(await finishTrace(root, id, r.options), true);
	assert.deepEqual(r.got.calls, ["POST /runner/spans"]);
	assert.deepEqual(r.artifact().sort(), [`implement.${id}.jsonl`, `implement.${id}.spans.json`]);
	assert.equal(existsSync(traceFiles(root, id).header), false, "not tried again");
});

test("a failed upload is a warning, keeps the redacted copy, and the final step finishes it", async () => {
	for (const how of [{ spans: 500 }, { spans: "hang" }, { spans: 404 }, { transcript: 502 }, { transcript: "hang" }] as const) {
		const root = temp();
		const r = relay(root, how);
		const id = captured(root);
		assert.equal(await finishTrace(root, id, r.options), true, JSON.stringify(how));
		assert.equal(r.logs.length, 1);
		assert.match(r.logs[0] ?? "", /^::warning::Uploading the trace of stage implement failed: .+ Its redacted copy is in the run's artifact\.$/);
		// Tried twice, but a refusal only once.
		const failing = "spans" in how ? "POST /runner/spans" : "PUT /runner/transcript";
		assert.equal(r.got.calls.filter((c) => c === failing).length, how.spans === 404 ? 1 : 2);
		assert.equal(r.artifact().length, 2);
		assert.ok(existsSync(traceFiles(root, id).header));

		// The relay is back; it already has the spans when only the transcript failed.
		r.got.answer = "transcript" in how ? { spans: 409 } : {};
		assert.equal(await finishUnfinished(root, r.options), 1);
		assert.match(r.logs[1] ?? "", /finished, but its trace wasn't uploaded/);
		assert.deepEqual(r.artifact(), []);
		assert.deepEqual(readdirSync(root).filter((f) => f !== "out"), []);
	}
});

test("a trace the relay already has whole isn't sent again", async () => {
	const root = temp();
	const r = relay(root, { spans: 409, wants: "stored" });
	assert.equal(await finishTrace(root, captured(root), r.options), true);
	assert.deepEqual(r.got.calls, ["POST /runner/spans"]);
	assert.deepEqual(r.artifact(), []);
});

test("the final step handles a cut-off stage before a failed upload", async () => {
	const root = temp();
	const r = relay(root, { spans: "hang" });
	captured(root, { stage: "first" });
	const cut = trace(root, { stage: "second", status: undefined, ended_at: undefined });
	writeFileSync(traceFiles(root, cut).transcript, '{"type":"feanor.stage","prompt":"p"}\n');
	await finishUnfinished(root, r.options);
	assert.deepEqual(r.logs.filter((l) => l.startsWith("Stage")).map((l) => l.split(" ")[1]), ["second", "first"]);
	r.got.answer = {};
	await finishUnfinished(root, r.options);
	assert.equal(r.got.spans[0]?.trace.status, "interrupted");
});

test("a blocked trace is never sent, and a dry run sends nothing", async () => {
	const root = temp();
	const r = relay(root);
	const id = trace(root);
	writeFileSync(traceFiles(root, id).transcript, `${JSON.stringify({ parts: ["qwertzui", "asdfghjk"] })}\n`);
	assert.equal(await finishTrace(root, id, { ...r.options, env: { ...r.options.env, ODD_SECRET: 'qwertzui","asdfghjk' } }), false);
	assert.equal(existsSync(traceFiles(root, id).header), false);
	assert.equal(await finishTrace(root, captured(root), { ...r.options, env: { ...r.options.env, FACTORY_DRY_RUN: "1" } }), true);
	assert.deepEqual(r.got.calls, []);
});

test("a transcript that is too large loses its images, then has its tool results cut", async () => {
	const big = randomBytes(150_000).toString("hex"); // 300,000 characters that hardly compress
	const image = { type: "image", source: { type: "base64", media_type: "image/png", data: randomBytes(300_000).toString("base64") } };
	const lines = [
		{ type: "assistant", message: { id: "m", model: "m", content: [{ type: "text", text: "said" }] } },
		{ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: big }, { type: "tool_result", tool_use_id: "b", content: [{ type: "text", text: big }, image] }] }, tool_use_result: { stdout: big } },
	];
	const send = async (maxBytes: number) => {
		const root = temp();
		const r = relay(root);
		const id = trace(root, { images: true });
		writeFileSync(traceFiles(root, id).transcript, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
		await finishTrace(root, id, { ...r.options, maxBytes });
		return { ...r, text: r.got.transcripts[0] ? gunzipSync(r.got.transcripts[0]).toString() : null };
	};
	const whole = (await send(10_000_000)).text ?? "";
	assert.ok(whole.includes(image.source.data) && whole.includes(big));
	const plain = (await send(600_000)).text ?? "";
	assert.ok(!plain.includes(image.source.data) && plain.includes(big));
	const short = (await send(250_000)).text ?? "";
	assert.ok(!short.includes(big) && short.includes(big.slice(0, 100 * 1024)));
	assert.equal(short.split("[cut: 300000 characters]").length, 4);
	assert.equal(short.trim().split("\n").length, 2, "the lines a span points to are still there");
	const none = await send(1000);
	assert.equal(none.text, null);
	assert.match(none.logs[0] ?? "", /too large/);
	assert.equal(none.artifact().length, 2);
});

test("end to end: a run uploads its trace after its step, names it there, and a relay that fails doesn't fail the run", async () => {
	for (const up of [true, false]) {
		const seen: { route: string; body: Buffer }[] = [];
		const server = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (c: Buffer) => chunks.push(c));
			req.on("end", () => {
				const route = `${req.method} ${(req.url ?? "").split("?")[0]}`;
				if (route === "GET /token") {
					res.end(JSON.stringify({ value: "jwt" }));
					return;
				}
				seen.push({ route, body: Buffer.concat(chunks) });
				if (route === "PUT /runner/transcript") assert.equal(req.headers["content-length"], String(Buffer.concat(chunks).length));
				if (!up && /spans|transcript/.test(route)) res.statusCode = 503;
				res.end(route === "POST /runner/spans" ? JSON.stringify({ transcript: "wanted" }) : route === "POST /runner/token" ? "{}" : "[]");
			});
		});
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		const address = server.address();
		assert.ok(address && typeof address === "object");
		const url = `http://127.0.0.1:${address.port}`;
		const j = job(`${FAKE}say("a", "with " + process.env.GH_TOKEN); end();`);
		// Not a dry run, so `gh` is a fake that knows no comments.
		writeFileSync(join(j.root, "gh"), `#!${process.execPath}\nconst a = process.argv.slice(2).join(" "); console.log(/comments/.test(a) ? (/-X POST|--method POST|-f|--input/.test(a) ? '{"id":1}' : "[]") : '{"id":1,"default_branch":"main","object":{"sha":"a"}}');`);
		chmodSync(join(j.root, "gh"), 0o755);
		Object.assign(j.env, { FACTORY_DRY_RUN: "", FEANOR_RELAY_URL: url, ACTIONS_ID_TOKEN_REQUEST_URL: `${url}/token`, PATH: `${j.root}:${process.env.PATH}`, FACTORY_RUN_URL: "https://github.com/o/r/actions/runs/42", GITHUB_ACTOR: "u" });
		const { code, out } = await finished(j.node("run-stage.ts"));
		assert.equal(code, 0, out);
		const routes = seen.map((s) => s.route);
		assert.ok(routes.indexOf("POST /runner/trace") < routes.indexOf("POST /runner/spans"), routes.join());
		const step: unknown = JSON.parse(seen.find((s) => s.route === "POST /runner/trace")?.body.toString() ?? "null");
		const sent = TraceSpansSchema.parse(JSON.parse(seen.find((s) => s.route === "POST /runner/spans")?.body.toString() ?? "null"));
		assert.ok(typeof step === "object" && step !== null && "trace_id" in step && step.trace_id === sent.trace.id);
		assert.ok(!JSON.stringify(sent).includes(SECRETS.GH_TOKEN));
		if (up) {
			const file = gunzipSync(seen.find((s) => s.route === "PUT /runner/transcript")?.body ?? "").toString();
			assert.match(file, /with \[redacted:GH_TOKEN\]/);
			assert.ok(!existsSync(j.folder) || readdirSync(j.folder).length === 0);
		} else {
			assert.match(out, /::warning::Uploading the trace of stage bare failed/);
			assert.equal(readdirSync(j.folder).length, 2);
			// The final step tries again, and doesn't fail either.
			assert.equal((await finished(j.node("trace-upload.ts"))).code, 0);
			assert.equal(readdirSync(j.folder).length, 2);
		}
		server.close();
	}
});
