import assert from "node:assert/strict";
import { test } from "node:test";
import type { Span } from "../data/traces.ts";
import { cutText, MAX_TEXT, spanContent } from "./trace-content.ts";

const span = (type: Span["type"], ref: string | null, lines: number[]): Span => ({
	seq: 1, parent: 0, type, name: "x", ref, started_at: 0, duration_ms: 0, model: null, error: false,
	input_tokens: null, cache_read_tokens: null, cache_write_tokens: null, output_tokens: null, cost_usd: null, input_preview: null, output_preview: null, lines,
});
const text = (s: string, label: string | null = null) => ({ kind: "text", label, text: s });
const says = (content: unknown[], parent: string | null = null) => ({ type: "assistant", parent_tool_use_id: parent, message: { content } });
const told = (content: unknown, parent: string | null = null) => ({ type: "user", parent_tool_use_id: parent, message: { content } });
const result = (id: string, content: unknown) => ({ type: "tool_result", tool_use_id: id, content });

const lines = [
	/* 0 */ { type: "feanor.stage", prompt: "Do it <b>now</b>" },
	/* 1 */ says([{ type: "thinking", thinking: "Hmm" }, { type: "text", text: "Looking" }]),
	/* 2 */ says([{ type: "tool_use", id: "a", name: "Bash", input: { command: "ls\nls", timeout: 5 } }, { type: "tool_use", id: "s", name: "Agent", input: { prompt: "Check it" } }]),
	/* 3 */ says([{ type: "text", text: "Checking" }], "s"),
	/* 4 */ told([result("a", "one")]),
	/* 5 */ told([result("x", "inner")], "s"),
	/* 6 */ says([{ type: "text", text: "Checked" }], "s"),
	/* 7 */ told([result("s", [{ type: "text", text: "Report" }])]),
	/* 8 */ says([{ type: "text", text: "Done" }]),
	/* 9 */ { type: "result", subtype: "success", result: "All done" },
].map((l) => JSON.stringify(l));
const stage = span("stage", null, [0, 9]);
const agent = span("subagent", "s", [2, 5, 7]);

test("a stage: its prompt and its result, as they were written", () => {
	assert.deepEqual(spanContent(lines, stage, null), { input: [text("Do it <b>now</b>")], output: [text("All done")] });
	const stopped = [lines[0], JSON.stringify({ type: "result", subtype: "error_max_turns" })];
	assert.deepEqual(spanContent(stopped, span("stage", null, [0, 1]), null).output, [text("Ended with error_max_turns.")]);
	// Cut off before its result.
	assert.deepEqual(spanContent(lines, span("stage", null, [0]), null).output, []);
});

test("a turn: what it was told since the turn before it, and all it said", () => {
	const first = spanContent(lines, span("turn", "m1", [1, 2]), stage);
	assert.deepEqual(first.input, [text("Do it <b>now</b>")]);
	assert.deepEqual(first.output.map((p) => p.label), ["Thinking", null, "Calls Bash", "Calls Agent"]);
	// The subagent's own messages in between aren't the stage's.
	assert.deepEqual(spanContent(lines, span("turn", "m4", [8]), stage), { input: [text("one"), text("Report")], output: [text("Done")] });
});

test("a subagent's turns: the first is given its prompt, the next its own results", () => {
	assert.deepEqual(spanContent(lines, span("turn", "m2", [3]), agent).input, [text("Check it", "prompt")]);
	assert.deepEqual(spanContent(lines, span("turn", "m3", [6]), agent).input, [text("inner")]);
});

test("a tool call: each field of its input, and only its own result", () => {
	assert.deepEqual(spanContent(lines, span("tool", "a", [2, 4]), null), { input: [text("ls\nls", "command"), text("5", "timeout")], output: [text("one")] });
	assert.deepEqual(spanContent(lines, agent, null), { input: [text("Check it", "prompt")], output: [text("Report")] });
	assert.deepEqual(spanContent(lines, span("tool", "a", [2]), null).output, []);
});

test("a background subagent's output is its report, not the note that it started", () => {
	const call = lines[2];
	const started = JSON.stringify(told([result("s", "Launched")]));
	const ended = JSON.stringify({ type: "system", subtype: "task_notification", tool_use_id: "s", summary: "Late report" });
	assert.deepEqual(spanContent([call, started, ended], span("subagent", "s", [0, 1, 2]), null).output, [text("Late report")]);
	// A foreground one is announced before its result, which is the whole report.
	assert.deepEqual(spanContent([call, ended, started], span("subagent", "s", [0, 1, 2]), null).output, [text("Launched")]);
	assert.deepEqual(spanContent([call, started], span("subagent", "s", [0, 1]), null).output, [text("Launched")]);
});

test("images: only PNG, JPEG, GIF and WebP, only as base64; anything else is text", () => {
	const image = (source: object) => spanContent([lines[2], JSON.stringify(told([result("a", [{ type: "image", source }])]))], span("tool", "a", [0, 1]), null).output;
	for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"])
		assert.deepEqual(image({ type: "base64", media_type: type, data: "aGk=" }), [{ kind: "image", label: null, src: `data:${type};base64,aGk=` }]);
	assert.deepEqual(image({ type: "base64", media_type: "image/svg+xml", data: "aGk=" }), [text("[not shown: image/svg+xml]", "Image")]);
	assert.deepEqual(image({ type: "base64", media_type: "image/png", data: "[removed: image/png, 12 bytes]" }), [text("[removed: image/png, 12 bytes]", "Image")]);
	assert.deepEqual(image({ type: "base64", media_type: "image/png", data: 'x" onerror="y' }), [text("[not shown: image/png]", "Image")]);
	assert.deepEqual(image({ type: "url", media_type: "image/png", url: "https://a.example/x.png" }), [text("[not shown: image/png]", "Image")]);
});

test("lines that aren't there, or aren't JSON, leave the content empty", () => {
	assert.deepEqual(spanContent(["not json"], span("tool", "a", [0, 7]), null), { input: [], output: [] });
	assert.deepEqual(spanContent([], span("turn", "a", []), stage), { input: [], output: [] });
});

test("text over 100 KB is cut, never in half a character", () => {
	assert.deepEqual(cutText("a".repeat(MAX_TEXT)), { shown: "a".repeat(MAX_TEXT), left: 0 });
	assert.equal(cutText("a".repeat(MAX_TEXT + 3)).left, 3);
	const { shown, left } = cutText(`${"a".repeat(MAX_TEXT - 1)}😀b`);
	assert.equal(shown.length, MAX_TEXT - 1);
	assert.equal(left, 3);
});
