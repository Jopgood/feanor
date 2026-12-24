// Fixtures, all cleaned (texts and IDs replaced, unused fields dropped):
// - `transcript-real.jsonl` is from a real Feanor run: several lines per turn, parallel tool calls and images.
// - `transcript-subagents.jsonl` and `telemetry-subagents.json` are from one run of the real Claude Code
//   2.1.358 against a stand-in for the Claude API: nested and background subagents, and two result
//   lines. Its token counts are the stand-in's. No real Feanor run had used a subagent yet.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildSpans, preview } from "./spans.ts";
import { apiRequests } from "./trace-capture.ts";
import type { ApiRequest, TraceHeader } from "./schemas/trace.ts";
import type { Span, TraceSpans } from "./schemas/trace.ts";

const fixture = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const lines = (f: string): unknown[] => fixture(f).split("\n").filter(Boolean).map((l): unknown => JSON.parse(l));
const telemetry = (): ApiRequest[] => {
	const bodies: unknown = JSON.parse(fixture("telemetry-subagents.json"));
	assert.ok(Array.isArray(bodies));
	return bodies.flatMap(apiRequests);
};
const header = (started: string, over: Partial<TraceHeader> = {}): TraceHeader => ({
	id: "00000000-0000-4000-8000-000000000001", issue: 7, run_id: "42", stage: "implement", model: "opus", started_at: Date.parse(started), images: false, status: "ok", ...over,
});
const AGENTS = "2026-12-24T10:40:56.300Z";
const REAL = "2026-12-22T23:23:16.000Z";
const turnCosts = (t: TraceSpans) => t.spans.filter((s) => s.type === "turn").reduce((a, s) => a + (s.cost_usd ?? Number.NaN), 0);
const near = (a: number | null, b: number | null) => assert.ok(a !== null && b !== null && Math.abs(a - b) < 1e-9, `${a} is ${b}`);
const by = (t: TraceSpans, name: string): Span => t.spans.find((s) => s.name === name) ?? assert.fail(`no span ${name}`);
const parentOf = (t: TraceSpans, s: Span) => (s.parent === null ? undefined : t.spans[s.parent]);

test("apiRequests keeps only api_request events, and reads a missing number as null", () => {
	const events = telemetry();
	assert.equal(events.length, 12);
	assert.equal(events[0]?.output_tokens, 41);
	assert.equal(events[0]?.cost_usd, 0.003162);
	const a = (key: string, value: object) => ({ key, value });
	const body = { resourceLogs: [{ scopeLogs: [{ logRecords: [{ attributes: [a("event.name", { stringValue: "api_request" }), a("event.timestamp", { stringValue: REAL }), a("input_tokens", { intValue: "12" }), a("cost_usd", { stringValue: "n/a" })] }] }] }] };
	const [e] = apiRequests(body);
	assert.equal(e?.input_tokens, 12);
	assert.equal(e?.cost_usd, null);
	assert.equal(e?.output_tokens, null);
	assert.throws(() => apiRequests({ resourceLogs: 1 }), /Claude Code telemetry/);
});

test("nested and background subagents: each turn sits in the subagent that made it", () => {
	const t = buildSpans(header(AGENTS), lines("transcript-subagents.jsonl"), telemetry());
	assert.equal(t.spans[0]?.type, "stage");
	const [outer, inner, slow] = [by(t, "Outer review"), by(t, "Inner look"), by(t, "Slow check")];
	assert.deepEqual([outer.type, inner.type, slow.type], ["subagent", "subagent", "subagent"]);
	assert.equal(parentOf(t, parentOf(t, inner) ?? inner), outer);
	const turnsIn = (s: Span) => t.spans.filter((x) => x.type === "turn" && x.parent === s.seq).length;
	assert.deepEqual([turnsIn(outer), turnsIn(inner), turnsIn(slow)], [3, 2, 2]);
	// A subagent's totals hold the turns of the subagents inside it.
	const tokens = telemetry().slice(2, 7).reduce((a, e) => a + (e.output_tokens ?? 0), 0);
	assert.equal(outer.output_tokens, tokens);
	const turnsUnder = (s: Span): number[] => t.spans.filter((x) => x.parent === s.seq).flatMap((x) => [...(x.type === "turn" ? [x.cost_usd ?? 0] : []), ...turnsUnder(x)]);
	near(outer.cost_usd, turnsUnder(outer).reduce((a, b) => a + b, 0));
	// The background one ends at its notification, long after the call that started it returned.
	assert.ok(slow.duration_ms > 4000);
	assert.equal(slow.output_preview, "Background report.");
	assert.ok((parentOf(t, slow)?.duration_ms ?? 0) < 1000);
	// Every parent comes before its children, and foreground children sit inside it in time.
	for (const s of t.spans) assert.ok(s.parent === null || s.parent < s.seq);
	for (const s of t.spans.filter((x) => x.type === "tool")) {
		const p = parentOf(t, s) ?? assert.fail();
		assert.ok(s.started_at >= p.started_at && s.started_at + s.duration_ms <= p.started_at + p.duration_ms, s.name);
	}
});

test("several lines per turn and two result lines: per-turn costs plus Other requests are the stage's total", () => {
	const all = lines("transcript-subagents.jsonl");
	const t = buildSpans(header(AGENTS), all, telemetry());
	const first = t.spans.filter((s) => s.type === "turn")[0];
	assert.equal(first?.lines.length, 4);
	assert.equal(first?.output_preview, "Looking.");
	assert.equal(t.spans.filter((s) => s.parent === first?.seq).length, 2);
	assert.equal(t.spans.find((s) => s.type === "tool" && s.error)?.output_preview?.startsWith("Exit code 2"), true);
	// The last result line's cost is cumulative, and its text is the stage's output.
	assert.equal(t.trace.cost_usd, 0.207036);
	assert.equal(t.trace.output_tokens, 558);
	assert.equal(t.spans[0]?.output_preview, "Final answer.");
	assert.equal(t.trace.other_cost_usd, 0);
	near(turnCosts(t), t.trace.cost_usd);

	// The same run with a compaction, a request no turn has: an event, and a higher total.
	const extra: ApiRequest = { sequence: 9999, request_id: "req_compact", ended_at: Date.parse(AGENTS) + 3000, duration_ms: 500, input_tokens: 10, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 5, cost_usd: 0.05 };
	const dearer = all.map((l) => (typeof l === "object" && l !== null && "total_cost_usd" in l ? { ...l, total_cost_usd: 0.257036 } : l));
	const c = buildSpans(header(AGENTS), dearer, [...telemetry(), extra, extra]);
	near(c.trace.other_cost_usd, 0.05);
	near(turnCosts(c) + (c.trace.other_cost_usd ?? 0), c.trace.cost_usd);
	assert.equal(c.trace.output_tokens, 563);
});

test("no telemetry: input tokens per turn, output and cost for the stage only, and never a guess", () => {
	const t = buildSpans(header(REAL), lines("transcript-real.jsonl"), []);
	const turns = t.spans.filter((s) => s.type === "turn");
	assert.ok(turns.length > 5);
	for (const s of turns) {
		assert.ok((s.input_tokens ?? 0) > 0);
		assert.equal(s.output_tokens, null);
		assert.equal(s.cost_usd, null);
	}
	assert.ok(turns.some((s) => s.lines.length > 2), "several lines per turn");
	assert.equal(t.trace.cost_usd, 0.98584020);
	assert.equal(t.trace.output_tokens, 7029);
	assert.equal(t.trace.other_cost_usd, null);
	// A subagent without telemetry shows no output or cost either.
	const s = by(buildSpans(header(AGENTS), lines("transcript-subagents.jsonl"), []), "Outer review");
	assert.ok((s.input_tokens ?? 0) > 0);
	assert.deepEqual([s.output_tokens, s.cost_usd], [null, null]);
});

test("one missing event leaves its turn, and what adds it up, unknown", () => {
	const t = buildSpans(header(AGENTS), lines("transcript-subagents.jsonl"), telemetry().filter((_, i) => i !== 4));
	assert.equal(by(t, "Inner look").cost_usd, null);
	assert.equal(by(t, "Outer review").cost_usd, null);
	assert.notEqual(by(t, "Slow check").cost_usd, null);
	// The stage still has its own, from the result line.
	assert.equal(t.trace.cost_usd, 0.207036);
	assert.equal(t.trace.output_tokens, 558);
	assert.equal(t.trace.other_cost_usd, 0);
});

test("a cut-off stage is interrupted: open calls end with it, and its total is what its requests cost", () => {
	const cut = lines("transcript-subagents.jsonl").slice(0, 16);
	const events = telemetry();
	const t = buildSpans(header(AGENTS, { status: undefined }), cut, events.slice(0, 3));
	assert.equal(t.trace.status, "interrupted");
	near(t.trace.cost_usd, events.slice(0, 3).reduce((a, e) => a + (e.cost_usd ?? 0), 0));
	const outer = by(t, "Outer review");
	assert.equal(outer.started_at + outer.duration_ms, t.trace.started_at + t.trace.duration_ms);
	assert.equal(outer.output_preview, null);
	// With a request unaccounted for, there is no total to show.
	const missing = buildSpans(header(AGENTS, { status: undefined }), cut, events.slice(0, 2)).trace;
	assert.deepEqual([missing.cost_usd, missing.output_tokens], [null, null]);
});

test("odd lines add no span, an unknown parent is the stage, and tool_progress makes no subagent", () => {
	const at = "2026-12-22T23:23:20.000Z";
	const say = (id: string, parent: string | null, content: object[]) => ({ type: "assistant", timestamp: at, parent_tool_use_id: parent, request_id: `r${id}`, message: { id, model: "m", content } });
	const t = buildSpans(header(REAL), [
		{ type: "feanor.stage", prompt: "Do it.", timestamp: REAL }, { type: "feanor.invalid_line", bytes: 3 }, 12, null, { type: "assistant", message: "?" },
		say("a", "toolu_gone", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }]),
		{ type: "tool_progress", parent_tool_use_id: "t1", tool_use_id: "t1", written_at: at },
		say("b", null, [{ type: "tool_use", id: "t2", name: "Skill", input: { skill: "x" } }]),
		say("c", "t2", [{ type: "text", text: "in a forked skill" }]),
	], []);
	assert.deepEqual(t.spans.map((s) => [s.type, s.parent]), [["stage", null], ["turn", 0], ["tool", 1], ["turn", 0], ["subagent", 3], ["turn", 4]]);
	assert.equal(t.spans[0]?.input_preview, "Do it.");
	assert.equal(t.spans[1]?.input_preview, "Do it.");
	assert.deepEqual(t.spans[5]?.lines, [8]);
});

test("a trace keeps its first spans, and counts the rest; its totals still cover every turn", () => {
	const all = lines("transcript-subagents.jsonl");
	const full = buildSpans(header(AGENTS), all, telemetry());
	const t = buildSpans(header(AGENTS), all, telemetry(), 5);
	assert.equal(t.spans.length, 5);
	assert.equal(t.trace.spans_dropped, full.spans.length - 5);
	assert.equal(t.trace.cost_usd, full.trace.cost_usd);
});

test("previews are 200 characters, and never end in half of one", () => {
	assert.equal(preview("x".repeat(500))?.length, 200);
	assert.equal(preview(`${"x".repeat(199)}😀`), "x".repeat(199));
	assert.equal(preview(""), null);
});
