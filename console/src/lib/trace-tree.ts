// The trace page's waterfall (specs/run-traces.md, Console): the spans as a tree, the rows shown for
// what is collapsed and searched, and where each bar sits on the stage's time axis. Pure, so it is
// tested without a browser.
import type { Span, Trace } from "../data/traces.ts";
import { formatCompactNumber } from "./format.ts";
import { stepTime } from "./steps.ts";

export interface TraceNode {
	span: Span;
	/** 0 for the stage. */
	depth: number;
	/** The parent's `seq`; null for the stage. */
	parent: number | null;
	/** The children's `seq`s, in order. */
	children: number[];
}

/** Every span by its `seq`, in the order the waterfall shows them: each parent, then what is inside it. */
export type TraceTree = ReadonlyMap<number, TraceNode>;

/** The spans as a tree. One whose parent isn't there is put under the stage. */
export function buildTree(spans: readonly Span[]): TraceTree {
	const [root, ...rest] = spans.toSorted((a, b) => a.seq - b.seq);
	if (!root) return new Map();
	const nodes = new Map<number, TraceNode>([[root.seq, { span: root, depth: 0, parent: null, children: [] }]]);
	for (const span of rest) {
		// A parent always comes before its children, so it is already here.
		const parent = (span.parent === null ? undefined : nodes.get(span.parent)) ?? nodes.get(root.seq);
		if (!parent) continue;
		parent.children.push(span.seq);
		nodes.set(span.seq, { span, depth: parent.depth + 1, parent: parent.span.seq, children: [] });
	}
	const ordered = new Map<number, TraceNode>();
	const next = [root.seq];
	for (let seq = next.pop(); seq !== undefined; seq = next.pop()) {
		const node = nodes.get(seq);
		if (!node) continue;
		ordered.set(seq, node);
		next.push(...node.children.toReversed());
	}
	return ordered;
}

/** The spans above one, nearest first. */
export function ancestors(tree: TraceTree, seq: number): number[] {
	const out: number[] = [];
	for (let at = tree.get(seq)?.parent ?? null; at !== null; at = tree.get(at)?.parent ?? null) out.push(at);
	return out;
}

/** What starts collapsed: every subagent. */
export const collapsedAtFirst = (tree: TraceTree): ReadonlySet<number> =>
	new Set([...tree.values()].filter((n) => n.span.type === "subagent" && n.children.length).map((n) => n.span.seq));

/** `collapsed` without the spans above `seq`, so its row shows. The same set when nothing changes. */
export function reveal(tree: TraceTree, collapsed: ReadonlySet<number>, seq: number): ReadonlySet<number> {
	const above = new Set(ancestors(tree, seq));
	return [...collapsed].some((s) => above.has(s)) ? new Set([...collapsed].filter((s) => !above.has(s))) : collapsed;
}

/** `collapsed` with one span's row opened or closed. */
export function toggle(collapsed: ReadonlySet<number>, seq: number): ReadonlySet<number> {
	const out = new Set(collapsed);
	if (!out.delete(seq)) out.add(seq);
	return out;
}

export interface TraceFilter {
	/** Looked for in names and previews, in any case. */
	query: string;
	errorsOnly: boolean;
}

export const isFiltering = (f: TraceFilter): boolean => f.errorsOnly || f.query.trim() !== "";

export function matches(span: Span, f: TraceFilter): boolean {
	if (f.errorsOnly && !span.error) return false;
	const query = f.query.trim().toLowerCase();
	return query === "" || [span.name, span.input_preview, span.output_preview].some((s) => s?.toLowerCase().includes(query));
}

export interface TraceRow {
	node: TraceNode;
	/** False for a span shown only because a match is inside it. */
	match: boolean;
}

/** The rows shown. A filter shows its matches with the spans above them, whatever is collapsed. */
export function visibleRows(tree: TraceTree, collapsed: ReadonlySet<number>, filter: TraceFilter): TraceRow[] {
	const nodes = [...tree.values()];
	if (isFiltering(filter)) {
		const found = new Set(nodes.filter((n) => matches(n.span, filter)).map((n) => n.span.seq));
		const shown = new Set([...found].flatMap((seq) => [seq, ...ancestors(tree, seq)]));
		return nodes.filter((n) => shown.has(n.span.seq)).map((node) => ({ node, match: found.has(node.span.seq) }));
	}
	const hidden = new Set<number>();
	return nodes.flatMap((node) => {
		const { parent } = node;
		if (parent !== null && (hidden.has(parent) || collapsed.has(parent))) {
			hidden.add(node.span.seq);
			return [];
		}
		return [{ node, match: true }];
	});
}

/** Where a span's bar sits on the stage's time axis, in percent. Never outside it. */
export function bar(span: Pick<Span, "started_at" | "duration_ms">, stage: Pick<Trace, "started_at" | "duration_ms">): { left: number; width: number } {
	if (stage.duration_ms <= 0) return { left: 0, width: 100 };
	const at = (ms: number) => Math.min(100, Math.max(0, ((ms - stage.started_at) / stage.duration_ms) * 100));
	const left = at(span.started_at);
	return { left, width: at(span.started_at + span.duration_ms) - left };
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const STEPS = [
	...[100, 200, 500],
	...[1, 2, 5, 10, 15, 30].map((n) => n * SECOND),
	...[1, 2, 5, 10, 15, 30].map((n) => n * MINUTE),
	...[1, 2, 6, 12, 24].map((n) => n * HOUR),
];

/** The time axis's marks: round times after the start, at most `max` of them. */
export function axisTicks(duration: number, max = 4): { at: number; left: number }[] {
	if (duration <= 0) return [];
	const step = STEPS.find((s) => duration / s <= max) ?? Math.ceil(duration / max / HOUR) * HOUR;
	const out: { at: number; left: number }[] = [];
	// Not right at the end, where its label has no room.
	for (let at = step; at < duration * 0.96; at += step) out.push({ at, left: (at / duration) * 100 });
	return out;
}

// ---------- numbers ----------

/** What a number that couldn't be read shows as. */
export const UNKNOWN = "—";

/** 340 → "340ms", 3400 → "3.4s", 34000 → "34s", 61000 → "1m 1s". */
export function spanTime(ms: number): string {
	if (ms < SECOND) return `${Math.round(ms)}ms`;
	return ms < 9_950 ? `${(ms / SECOND).toFixed(1).replace(/\.0$/, "")}s` : stepTime(ms);
}

/** A cost with enough digits for one turn: 0.0123 → "$0.012". */
export function spanCost(usd: number | null): string {
	if (usd === null) return UNKNOWN;
	if (usd > 0 && usd < 0.0005) return "<$0.001";
	return `$${usd.toFixed(usd > 0 && usd < 0.1 ? 3 : 2)}`;
}

/** A token count, short. */
export const tokenCount = (n: number | null): string => (n === null ? UNKNOWN : formatCompactNumber(n));

type Tokens = Pick<Span, "input_tokens" | "cache_read_tokens" | "cache_write_tokens" | "output_tokens">;

/** Everything a request read: new input, and what it read from and wrote to the cache. Null when any part is unknown. */
export function tokensIn(t: Tokens): number | null {
	const { input_tokens: input, cache_read_tokens: read, cache_write_tokens: write } = t;
	return input === null || read === null || write === null ? null : input + read + write;
}
