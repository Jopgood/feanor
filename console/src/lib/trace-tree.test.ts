import assert from "node:assert/strict";
import { test } from "node:test";
import type { Span } from "../data/traces.ts";
import { ancestors, axisTicks, bar, buildTree, collapsedAtFirst, matches, reveal, spanCost, spanTime, toggle, tokenCount, tokensIn, visibleRows } from "./trace-tree.ts";

const span = (seq: number, parent: number | null, type: Span["type"], over: Partial<Span> = {}): Span => ({
	seq, parent, type, name: `${type} ${seq}`, ref: null, started_at: 1000 + seq * 10, duration_ms: 10, model: null, error: false,
	input_tokens: null, cache_read_tokens: null, cache_write_tokens: null, output_tokens: null, cost_usd: null, input_preview: null, output_preview: null, lines: [], ...over,
});

/** A stage with a subagent inside a subagent. Turn 5 of the outer one comes after the stage's next turn, as a background one's does. */
const spans = [
	span(0, null, "stage"),
	span(1, 0, "turn"),
	span(2, 1, "subagent", { name: "Outer review" }),
	span(3, 2, "turn"),
	span(4, 0, "turn", { output_preview: "All done" }),
	span(5, 2, "turn"),
	span(6, 5, "subagent", { name: "Inner look" }),
	span(7, 6, "turn"),
	span(8, 7, "tool", { name: "Bash", error: true, input_preview: "pnpm TEST" }),
];
const tree = buildTree(spans);
const none = { query: "", errorsOnly: false };
const seqs = (rows: ReturnType<typeof visibleRows>) => rows.map((r) => r.node.span.seq);

test("the tree lists each parent, then all that is inside it, with its depth", () => {
	assert.deepEqual([...tree.keys()], [0, 1, 2, 3, 5, 6, 7, 8, 4]);
	assert.deepEqual([...tree.values()].map((n) => n.depth), [0, 1, 2, 3, 3, 4, 5, 6, 1]);
	assert.deepEqual(ancestors(tree, 8), [7, 6, 5, 2, 1, 0]);
	assert.equal(buildTree([]).size, 0);
	// In any order, and with a parent that isn't there.
	assert.deepEqual([...buildTree([span(9, 77, "tool"), span(0, null, "stage")]).values()].map((n) => [n.span.seq, n.parent, n.depth]), [[0, null, 0], [9, 0, 1]]);
});

test("a very deep trace doesn't overflow", () => {
	const deep = Array.from({ length: 5000 }, (_, i) => span(i, i ? i - 1 : null, i ? "subagent" : "stage"));
	assert.equal(visibleRows(buildTree(deep), new Set(), none).length, 5000);
});

test("subagents start collapsed, and a collapsed row hides everything inside it", () => {
	const first = collapsedAtFirst(tree);
	assert.deepEqual([...first], [2, 6]);
	assert.deepEqual(seqs(visibleRows(tree, first, none)), [0, 1, 2, 4]);
	assert.deepEqual(seqs(visibleRows(tree, toggle(first, 2), none)), [0, 1, 2, 3, 5, 6, 4]);
	assert.deepEqual([...toggle(toggle(first, 2), 2)].sort(), [2, 6]);
	assert.deepEqual(seqs(visibleRows(tree, new Set([0]), none)), [0]);
});

test("a linked span's row shows, and nothing else opens", () => {
	const first = collapsedAtFirst(tree);
	assert.deepEqual([...reveal(tree, first, 3)], [6]);
	assert.deepEqual([...reveal(tree, first, 8)], []);
	// A subagent's own row shows without opening it, and a span that isn't there changes nothing.
	assert.equal(reveal(tree, new Set([6]), 6).has(6), true);
	assert.equal(reveal(tree, first, 99), first);
});

test("search looks in names and previews, in any case, and shows matches under their parents", () => {
	const all = collapsedAtFirst(tree);
	const rows = visibleRows(tree, all, { query: " pnpm test ", errorsOnly: false });
	assert.deepEqual(seqs(rows), [0, 1, 2, 5, 6, 7, 8]);
	assert.deepEqual(rows.filter((r) => r.match).map((r) => r.node.span.seq), [8]);
	assert.deepEqual(seqs(visibleRows(tree, all, { query: "outer", errorsOnly: false })), [0, 1, 2]);
	assert.deepEqual(seqs(visibleRows(tree, all, { query: "all done", errorsOnly: false })), [0, 4]);
	assert.deepEqual(visibleRows(tree, all, { query: "nowhere", errorsOnly: false }), []);
});

test("Errors only, and with a search both must hold", () => {
	assert.deepEqual(visibleRows(tree, new Set(), { query: "", errorsOnly: true }).filter((r) => r.match).map((r) => r.node.span.seq), [8]);
	assert.equal(matches(spans[4], { query: "all done", errorsOnly: true }), false);
	assert.equal(matches(spans[8], { query: "bash", errorsOnly: true }), true);
});

test("bars sit on the stage's time, and never outside it", () => {
	const stage = { started_at: 1000, duration_ms: 200 };
	assert.deepEqual(bar({ started_at: 1050, duration_ms: 100 }, stage), { left: 25, width: 50 });
	assert.deepEqual(bar({ started_at: 900, duration_ms: 150 }, stage), { left: 0, width: 25 });
	assert.deepEqual(bar({ started_at: 1150, duration_ms: 500 }, stage), { left: 75, width: 25 });
	assert.deepEqual(bar({ started_at: 5000, duration_ms: 5 }, stage), { left: 100, width: 0 });
	assert.deepEqual(bar({ started_at: 1000, duration_ms: 0 }, { started_at: 1000, duration_ms: 0 }), { left: 0, width: 100 });
});

test("the axis has a few round marks", () => {
	assert.deepEqual(axisTicks(871_000).map((t) => t.at), [300_000, 600_000]);
	assert.deepEqual(axisTicks(20_000).map((t) => t.left), [25, 50, 75]);
	assert.deepEqual(axisTicks(0), []);
	for (const ms of [50, 999, 61_000, 3_600_000, 90_000_000, 900_000_000]) assert.ok(axisTicks(ms).length <= 4, `${ms}`);
});

test("times, costs and tokens; what couldn't be read is a dash, never a guess", () => {
	assert.deepEqual([0, 340, 3400, 5000, 9_960, 34_000, 61_000].map(spanTime), ["0ms", "340ms", "3.4s", "5s", "10s", "34s", "1m 1s"]);
	assert.deepEqual([null, 0, 0.0001, 0.0123, 1.5].map(spanCost), ["—", "$0.00", "<$0.001", "$0.012", "$1.50"]);
	assert.deepEqual([null, 0, 1234].map(tokenCount), ["—", "0", "1.2k"]);
	assert.equal(tokensIn({ input_tokens: 1, cache_read_tokens: 20, cache_write_tokens: 300, output_tokens: null }), 321);
	assert.equal(tokensIn({ input_tokens: 1, cache_read_tokens: null, cache_write_tokens: 300, output_tokens: 5 }), null);
});
