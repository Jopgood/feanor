// The OpenTelemetry export (specs/run-traces.md, behaviors 26–28), through the relay's own route,
// against a fake OTLP receiver: an HTTP server on 127.0.0.1.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { MAX_SPANS } from "../../runner/schemas/trace.ts";
import type { Span, TraceSpans } from "../../runner/schemas/trace.ts";
import relay from "./index.ts";
import { d1, fakeCtx, fakeOidc, mockFetch } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import { exportHeaders, otlpTrace } from "./trace-export.ts";
import type { Env } from "./types/env.ts";
import type { AnyValue, OtlpSpan, OtlpTraces } from "./types/otlp.ts";

const ORIGIN = "https://relay.example";
const { token, jwks } = fakeOidc(ORIGIN);
const T0 = Date.UTC(2026, 11, 20, 9, 0);
/** The network, before a test replaces it. */
const realFetch = globalThis.fetch;

interface Received {
	method: string | undefined;
	url: string | undefined;
	headers: IncomingHttpHeaders;
	body: string;
}
type Answer = { status?: number; headers?: Record<string, string>; body?: string };

/** An OTLP receiver that keeps what it was sent and gives one answer. */
async function receiver(t: TestContext, { status = 200, headers = {}, body = '{"partialSuccess":{}}' }: Answer = {}) {
	const received: Received[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => {
			received.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
			res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(body);
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => server.close());
	const address = server.address();
	assert.ok(address && typeof address === "object");
	return { received, url: `http://127.0.0.1:${address.port}/v1/traces` };
}

const span = (seq: number, over: Partial<Span> = {}): Span => ({
	seq, parent: seq === 0 ? null : 0, type: "turn", name: `Turn ${seq}`, ref: `msg_${seq}`, started_at: T0 + seq, duration_ms: 5, model: "claude-opus-5-6",
	input_tokens: 1, cache_read_tokens: 20, cache_write_tokens: 300, output_tokens: 7, cost_usd: 0.25, error: false, input_preview: `in ${seq}`, output_preview: `out ${seq}`, lines: [seq], ...over,
});
/** A stage with two turns, a failed tool call, and a subagent with a turn of its own. */
const spans = (): Span[] => [
	span(0, { type: "stage", name: "implement", ref: null, model: "opus", input_tokens: 3, cache_read_tokens: 60, cache_write_tokens: 900, output_tokens: 21, cost_usd: 0.8, input_preview: "The prompt", output_preview: "Done" }),
	span(1),
	span(2, { parent: 1, type: "tool", name: "Bash", ref: "toolu_1", model: null, input_tokens: null, cache_read_tokens: null, cache_write_tokens: null, output_tokens: null, cost_usd: null, error: true, input_preview: '{"command":"ls","timeout":5}', output_preview: "No such file" }),
	span(3, { parent: 1, type: "subagent", name: "Find the config", ref: "toolu_2", model: null, input_preview: "Look for it" }),
	span(4, { parent: 3 }),
	span(5, { cache_read_tokens: 0 }),
];
const upload = (over: Partial<TraceSpans["trace"]> = {}, all: Span[] = spans()): TraceSpans => ({
	trace: {
		id: randomUUID(), issue: 9, run_id: "from the body", stage: "implement", model: "opus", status: "ok", started_at: T0, duration_ms: 60_000,
		input_tokens: 3, cache_read_tokens: 60, cache_write_tokens: 900, output_tokens: 21, cost_usd: 0.8, other_cost_usd: 0.05, spans_dropped: 0, ...over,
	},
	spans: all,
});

/** The relay with the export's settings. Only the JWKS and, through `network`, the receiver are reachable. */
function setup(t: TestContext, vars: Partial<Omit<Env, "DB">>, network: typeof fetch = realFetch) {
	const env: TestEnv = { DB: d1(), ...vars };
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r')");
	const lines: string[] = [];
	t.mock.method(console, "log", (line: string) => void lines.push(line));
	const calls: string[] = [];
	mockFetch(t, (url, init) => {
		if (url.endsWith("/.well-known/jwks")) return Response.json(jwks);
		calls.push(url);
		return network(url, init);
	});
	const post = async (body: TraceSpans) => {
		const ctx = fakeCtx();
		const request = new Request(`${ORIGIN}/runner/spans`, { method: "POST", headers: { authorization: `Bearer ${token({ run_id: 77 })}` }, body: JSON.stringify(body) });
		const r = await relay.fetch(request, env, ctx);
		// Twice: a failed export hands its own row's insert to waitUntil.
		await ctx.settled();
		await ctx.settled();
		return r;
	};
	const all = (sql: string) => env.DB.raw.prepare(sql).all();
	return { env, post, calls, lines, rows: () => all("SELECT * FROM activity"), stored: () => all("SELECT * FROM spans").length };
}

/** An attribute's value; content, which is sent as a JSON string, is parsed. */
const plain = (key: string, v: AnyValue): unknown => (/messages$|tool\.call\.(arguments|result)$/.test(key) ? JSON.parse(String(Object.values(v)[0])) : Object.values(v)[0]);
const attrs = (s: OtlpSpan | undefined) => Object.fromEntries((s?.attributes ?? []).map((a) => [a.key, plain(a.key, a.value)]));
// The fake receiver was sent the relay's own JSON.
const parsed = (r: Received | undefined): OtlpTraces => JSON.parse(r?.body ?? "") as OtlpTraces;
const spansIn = (o: OtlpTraces): OtlpSpan[] => o.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans));

test("without a destination nothing is sent", async (t) => {
	for (const TRACE_EXPORT_URL of [undefined, "", "  "]) {
		const { post, calls, rows } = setup(t, { TRACE_EXPORT_URL, TRACE_EXPORT_HEADERS: "a=b", TRACE_EXPORT_PREVIEWS: "true" });
		assert.equal((await post(upload())).status, 200);
		assert.deepEqual([calls, rows()], [[], []]);
		t.mock.restoreAll();
	}
});

test("a stored trace is sent once, as OTLP/HTTP JSON with the GenAI attributes", async (t) => {
	const { received, url } = await receiver(t);
	const { post, rows } = setup(t, { TRACE_EXPORT_URL: url, TRACE_EXPORT_HEADERS: "Authorization=Basic cGs6c2s=, x-extra=a%2Cb" });
	const body = upload();
	assert.equal((await post(body)).status, 200);
	assert.equal((await post(body)).status, 409, "already stored");
	assert.equal(received.length, 1, "a repeated upload isn't exported again");
	const [r] = received;
	assert.deepEqual([r?.method, r?.url, r?.headers["content-type"], r?.headers.authorization, r?.headers["x-extra"]], ["POST", "/v1/traces", "application/json", "Basic cGs6c2s=", "a,b"]);
	assert.deepEqual(rows(), [], "a success isn't logged");

	const otlp = parsed(r);
	assert.deepEqual(otlp.resourceSpans[0]?.resource.attributes, [{ key: "service.name", value: { stringValue: "feanor" } }]);
	const sent = spansIn(otlp);
	const id = (i: number) => sent[i]?.spanId;
	assert.ok(sent.every((s) => s.traceId === body.trace.id.replaceAll("-", "") && /^[0-9a-f]{16}$/.test(s.spanId)));
	assert.equal(new Set(sent.map((s) => s.spanId)).size, 6);
	assert.deepEqual(sent.map((s) => s.parentSpanId), [undefined, id(0), id(1), id(1), id(3), id(0)]);
	assert.deepEqual(sent.map((s) => [s.name, s.kind]), [["invoke_agent implement", 1], ["chat", 3], ["execute_tool Bash", 1], ["invoke_agent", 1], ["chat", 3], ["chat", 3]]);
	assert.deepEqual([sent[1]?.startTimeUnixNano, sent[1]?.endTimeUnixNano], [`${T0 + 1}000000`, `${T0 + 6}000000`]);
	assert.deepEqual(sent.map((s) => s.status), [undefined, undefined, { code: 2 }, undefined, undefined, undefined]);

	// Its usage is its own two turns' (321 + 301 in), without the subagent's; the totals include it.
	assert.deepEqual(attrs(sent[0]), {
		"gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "implement", "gen_ai.agent.invocation.root": true, "gen_ai.request.model": "opus",
		"gen_ai.usage.input_tokens": "622", "gen_ai.usage.output_tokens": "14",
		"feanor.total.input_tokens": "963", "feanor.total.cache_read.input_tokens": "60", "feanor.total.cache_write.input_tokens": "900", "feanor.total.output_tokens": "21",
		"feanor.repo": "o/r", "feanor.issue": "9", "feanor.run_id": "77", "feanor.status": "ok", "feanor.other_cost_usd": 0.05, "feanor.name": "implement", "feanor.cost_usd": 0.8,
	});
	assert.deepEqual(attrs(sent[1]), {
		"gen_ai.operation.name": "chat", "gen_ai.provider.name": "anthropic", "gen_ai.response.model": "claude-opus-5-6", "gen_ai.response.id": "msg_1",
		"gen_ai.usage.input_tokens": "321", "gen_ai.usage.cache_read.input_tokens": "20", "gen_ai.usage.cache_write.input_tokens": "300", "gen_ai.usage.output_tokens": "7",
		"feanor.name": "Turn 1", "feanor.cost_usd": 0.25,
	});
	assert.deepEqual(attrs(sent[2]), { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "Bash", "gen_ai.tool.call.id": "toolu_1", "error.type": "_OTHER", "feanor.name": "Bash" });
	const subagent = attrs(sent[3]);
	assert.deepEqual([subagent["feanor.name"], subagent["gen_ai.agent.name"], subagent["gen_ai.usage.input_tokens"]], ["Find the config", undefined, "321"]);
	assert.ok(!("gen_ai.usage.cache_read.input_tokens" in attrs(sent[5])), "a zero cache count is left out");
});

test("previews are sent only when their setting is on", async (t) => {
	const { received, url } = await receiver(t);
	const content = ["The prompt", "in 1", "out 1", "No such file", "timeout", "Look for it"];
	for (const TRACE_EXPORT_PREVIEWS of [undefined, "", "false", "0", "off", "no"]) {
		const { post } = setup(t, { TRACE_EXPORT_URL: url, TRACE_EXPORT_PREVIEWS });
		await post(upload());
		const body = received.pop()?.body ?? "";
		assert.ok(body.includes("execute_tool"), "sent");
		assert.deepEqual(content.filter((c) => body.includes(c)), [], String(TRACE_EXPORT_PREVIEWS));
		t.mock.restoreAll();
	}
	for (const TRACE_EXPORT_PREVIEWS of ["true", " True ", "1"]) {
		const { post } = setup(t, { TRACE_EXPORT_URL: url, TRACE_EXPORT_PREVIEWS });
		await post(upload());
		const [stage, turn, tool] = spansIn(parsed(received.pop())).map(attrs);
		assert.deepEqual(stage?.["gen_ai.input.messages"], [{ role: "user", parts: [{ type: "text", content: "The prompt" }] }]);
		assert.deepEqual(turn?.["gen_ai.output.messages"], [{ role: "assistant", parts: [{ type: "text", content: "out 1" }] }]);
		assert.deepEqual([tool?.["gen_ai.tool.call.arguments"], tool?.["gen_ai.tool.call.result"]], [{ command: "ls", timeout: 5 }, { value: "No such file" }]);
		t.mock.restoreAll();
	}
});

test("a cut or missing preview, and any JSON a tool was given", () => {
	const tool = (input_preview: string | null) => {
		const all = [span(0, { type: "stage" }), span(1, { type: "tool", name: "Edit", input_preview, output_preview: null })];
		return attrs(spansIn(otlpTrace(upload({}, all), "o/r", "77", true))[1]);
	};
	assert.deepEqual(tool('{"file":"a.ts","text":"cut he')["gen_ai.tool.call.arguments"], { preview: '{"file":"a.ts","text":"cut he' });
	assert.deepEqual(tool("[1]")["gen_ai.tool.call.arguments"], { preview: "[1]" });
	assert.deepEqual(tool('{"a":[1.5,null,true],"b":{}}')["gen_ai.tool.call.arguments"], { a: [1.5, null, true], b: {} });
	assert.ok(!Object.keys(tool(null)).some((k) => k.startsWith("gen_ai.tool.call.a") || k.startsWith("gen_ai.tool.call.r")));
});

test("a number that couldn't be read is left out, not sent as 0", () => {
	const unread = { input_tokens: 4, cache_read_tokens: null, cache_write_tokens: null, output_tokens: null, cost_usd: null };
	const [stage, turn] = spansIn(otlpTrace(upload({ other_cost_usd: null }, [span(0, { type: "stage", ...unread }), span(1, unread), span(2)]), "o/r", "77", false)).map(attrs);
	for (const s of [stage, turn]) assert.deepEqual(Object.keys(s ?? {}).filter((k) => /tokens|cost/.test(k)), []);
	// An agent's own usage can't be added up from the spans that were kept.
	const dropped = attrs(spansIn(otlpTrace(upload({ spans_dropped: 3 }), "o/r", "77", false))[0]);
	assert.deepEqual([dropped["feanor.spans_dropped"], dropped["gen_ai.usage.input_tokens"], dropped["feanor.total.input_tokens"]], ["3", undefined, "963"]);
});

test("the largest trace the relay takes has an ID for every span", () => {
	const sent = spansIn(otlpTrace(upload({}, Array.from({ length: MAX_SPANS }, (_, i) => span(i, i === 0 ? { type: "stage" } : {}))), "o/r", "77", true));
	assert.equal(new Set(sent.map((s) => s.spanId).filter((id) => /^[0-9a-f]{16}$/.test(id))).size, MAX_SPANS);
});

const SECRET = "sk-very-secret";
const failures: [string, Answer, Record<string, unknown>][] = [
	["an error status", { status: 401, body: `bad key ${SECRET}` }, { status: 401, error: "The destination answered 401" }],
	["a redirect, which isn't followed", { status: 307, headers: { Location: "/elsewhere" } }, { status: 307, error: "The destination answered 307" }],
	["a partial success", { body: JSON.stringify({ partialSuccess: { rejectedSpans: "2", errorMessage: SECRET } }) }, { status: 200, error: "The destination refused some spans (2)" }],
];
for (const [name, answer, data] of failures) {
	test(`a failed export is one warning, and the trace stays stored: ${name}`, async (t) => {
		const { received, url } = await receiver(t, answer);
		const { post, rows, lines, stored } = setup(t, { TRACE_EXPORT_URL: `${url}?key=${SECRET}`, TRACE_EXPORT_HEADERS: `Authorization=Bearer ${SECRET}` });
		const r = await post(upload());
		assert.deepEqual([r.status, await r.json(), stored()], [200, { transcript: "no-bucket" }, 6]);
		assert.equal(received.length, 1, "not retried");
		assert.equal(rows().length, 1);
		const [row] = rows();
		assert.deepEqual(
			[row?.kind, row?.level, row?.source, row?.outcome, row?.repo, row?.issue, row?.run_id, row?.stage, JSON.parse(String(row?.data))],
			["error", "warn", "relay", "failed", "o/r", 9, "77", "implement", { where: "trace export", ...data }],
		);
		assert.ok(!lines.join().includes(SECRET) && !lines.join().includes("127.0.0.1"));
	});
}

test("a destination that can't be reached, doesn't answer, or is set wrong is one warning that quotes no setting", async (t) => {
	const ok = "https://otlp.example/v1/traces";
	const cases: [Partial<Omit<Env, "DB">>, Error | null, string][] = [
		[{ TRACE_EXPORT_URL: ok }, new TypeError(`fetch failed: ${ok} ${SECRET}`), "Couldn't reach the destination"],
		[{ TRACE_EXPORT_URL: ok }, new DOMException(SECRET, "TimeoutError"), "No answer within 10 seconds"],
		[{ TRACE_EXPORT_URL: `otlp.example/${SECRET}` }, null, "TRACE_EXPORT_URL isn't an http(s) URL without a password"],
		[{ TRACE_EXPORT_URL: `https://me:${SECRET}@otlp.example/` }, null, "TRACE_EXPORT_URL isn't an http(s) URL without a password"],
		[{ TRACE_EXPORT_URL: ok, TRACE_EXPORT_HEADERS: SECRET }, null, "TRACE_EXPORT_HEADERS isn't name=value pairs separated by commas"],
		[{ TRACE_EXPORT_URL: ok, TRACE_EXPORT_HEADERS: `a=${SECRET}%` }, null, "TRACE_EXPORT_HEADERS isn't name=value pairs separated by commas"],
	];
	for (const [vars, thrown, error] of cases) {
		const { post, rows, lines, calls, stored } = setup(t, vars, () => Promise.reject(thrown ?? new Error("not called")));
		assert.equal((await post(upload())).status, 200);
		assert.deepEqual([stored(), calls.length, rows().length], [6, thrown ? 1 : 0, 1], error);
		assert.equal(JSON.parse(String(rows()[0]?.data)).error, error);
		assert.ok(!lines.join().includes(SECRET) && !lines.join().includes("otlp.example"));
		t.mock.restoreAll();
	}
});

test("the headers setting is OpenTelemetry's own format", () => {
	const of = (v?: string) => Object.fromEntries(exportHeaders(v));
	assert.deepEqual(of(undefined), { "content-type": "application/json" });
	assert.deepEqual(of("Authorization=Bearer%20abc==, x-id = 7 ,"), { authorization: "Bearer abc==", "x-id": "7", "content-type": "application/json" });
	assert.equal(of("content-type=text/plain")["content-type"], "application/json", "the body is always JSON");
});
