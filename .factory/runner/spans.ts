// Turns one stage's transcript into spans (specs/run-traces.md, Runner: spans): the stage, its turns,
// their tool calls and subagents, and the subagents' own turns, at any depth. It is a pure function
// of the redacted lines and the `api_request` events, so nothing here sees a secret.
import type { ApiRequest, TraceHeader } from "./schemas/trace.ts";
import { type ContentBlock, TranscriptLine } from "./schemas/transcript.ts";
import type { Span, SpanType, Tokens, TraceSpans } from "./types/trace.ts";

export const MAX_SPANS = 5000;
export const MAX_PREVIEW = 200;

/** The tools that start a subagent. `Task` is Agent's older name. */
const AGENT_TOOLS = new Set(["Agent", "Task"]);

const NO_TOKENS: Tokens = { input_tokens: null, cache_read_tokens: null, cache_write_tokens: null, output_tokens: null };

/** A span being built, before it has a duration and a parent's number. */
interface Draft extends Tokens {
	type: SpanType;
	name: string;
	ref: string | null;
	parent: Draft | null;
	start: number;
	end: number;
	/** A tool call or subagent whose end hasn't been seen. */
	open: boolean;
	background: boolean;
	model: string | null;
	cost: number | null;
	error: boolean;
	input: string | null;
	output: string | null;
	lines: Set<number>;
	children: Draft[];
}

/** The first `MAX_PREVIEW` characters, not ending in half a character. */
export function preview(s: string | null | undefined): string | null {
	return s ? s.slice(0, MAX_PREVIEW).replace(/[\ud800-\udbff]$/, "") : null;
}

const cents = (n: number): number => Math.round(n * 1e9) / 1e9;

/** The sum, or null when there is nothing to add or any part is unknown. */
function sum(values: readonly (number | null)[]): number | null {
	let total = 0;
	for (const v of values) {
		if (v === null) return null;
		total += v;
	}
	return values.length ? total : null;
}

const sumTokens = (parts: readonly Tokens[]): Tokens => ({
	input_tokens: sum(parts.map((p) => p.input_tokens)),
	cache_read_tokens: sum(parts.map((p) => p.cache_read_tokens)),
	cache_write_tokens: sum(parts.map((p) => p.cache_write_tokens)),
	output_tokens: sum(parts.map((p) => p.output_tokens)),
});

const time = (line: TranscriptLine): number | null => {
	const t = Date.parse(line.timestamp ?? line.written_at ?? "");
	return Number.isNaN(t) ? null : t;
};

/** What a `tool_result`'s content, or a message's, says as text. */
function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return content === undefined || content === null ? "" : JSON.stringify(content);
	return content
		.map((b: unknown) => (typeof b === "object" && b !== null && "text" in b && typeof b.text === "string" ? b.text : JSON.stringify(b)))
		.join("\n");
}

const field = (input: unknown, key: string): string | null => {
	if (typeof input !== "object" || input === null) return null;
	const v: unknown = Object.entries(input).find(([k]) => k === key)?.[1];
	return typeof v === "string" && v ? v : null;
};

/**
 * The trace of one stage run. `lines` are the redacted transcript's, parsed, one per line of the
 * file, so a span's `lines` point into it. `requests` may be empty: turns then have input tokens
 * only, and the stage keeps its totals from the result line.
 */
export function buildSpans(header: TraceHeader, lines: readonly unknown[], requests: readonly ApiRequest[], maxSpans = MAX_SPANS): TraceSpans {
	const drafts: Draft[] = [];
	const add = (type: SpanType, name: string, ref: string | null, parent: Draft | null, start: number): Draft => {
		const d: Draft = { ...NO_TOKENS, type, name: preview(name) ?? type, ref, parent, start, end: start, open: false, background: false, model: null, cost: null, error: false, input: null, output: null, lines: new Set(), children: [] };
		drafts.push(d);
		parent?.children.push(d);
		return d;
	};
	const stage = add("stage", header.stage, null, null, header.started_at);
	stage.model = header.model;
	stage.error = header.status === "failed";

	const turns = new Map<string, Draft>();
	/** Each turn's request, and whether it made one: Claude Code's own error messages didn't. */
	const requestOf = new Map<Draft, string | null>();
	const calls = new Map<string, Draft>();
	/** A turn's thinking, shown as its output when it says nothing else. */
	const thinking = new Map<Draft, string>();
	/** Per container (the stage or a subagent): when its last message came, and what it said. */
	const before = new Map<Draft, { at: number; text: string | null }>();
	let last = header.started_at;
	let result: TranscriptLine | null = null;

	/** Where a message belongs. A call that has messages of its own is a subagent, whatever its tool. */
	const containerOf = (line: TranscriptLine): Draft => {
		const call = line.parent_tool_use_id ? calls.get(line.parent_tool_use_id) : undefined;
		if (!call) return stage;
		call.type = "subagent";
		return call;
	};

	const assistant = (line: TranscriptLine, blocks: ContentBlock[], i: number, at: number) => {
		const container = containerOf(line);
		const key = line.message?.id ?? line.uuid ?? `line ${i}`;
		let turn = turns.get(key);
		if (!turn) {
			const n = container.children.filter((c) => c.type === "turn").length + 1;
			const since = before.get(container) ?? { at: container.start, text: container.input };
			turn = add("turn", `Turn ${n}`, line.message?.id ?? null, container, Math.min(since.at, at));
			turn.input = since.text;
			turn.model = line.message?.model ?? null;
			turns.set(key, turn);
		}
		if (line.message?.model !== "<synthetic>") requestOf.set(turn, line.request_id ?? requestOf.get(turn) ?? null);
		turn.lines.add(i);
		turn.end = Math.max(turn.end, at);
		if (line.error) turn.error = true;
		const usage = line.message?.usage;
		if (usage) {
			turn.input_tokens = usage.input_tokens ?? null;
			turn.cache_read_tokens = usage.cache_read_input_tokens ?? null;
			turn.cache_write_tokens = usage.cache_creation_input_tokens ?? null;
		}
		for (const b of blocks) {
			if (b.type === "text" && b.text) turn.output = turn.output ? `${turn.output}\n${b.text}` : b.text;
			if (b.type === "thinking" && b.thinking && !thinking.has(turn)) thinking.set(turn, b.thinking);
			if (b.type !== "tool_use" || !b.id) continue;
			const agent = AGENT_TOOLS.has(b.name ?? "");
			const name = (agent && (field(b.input, "description") ?? field(b.input, "subagent_type"))) || b.name || "tool";
			const call = add(agent ? "subagent" : "tool", name, b.id, turn, at);
			call.input = (agent && field(b.input, "prompt")) || (b.input === undefined ? null : JSON.stringify(b.input));
			call.open = true;
			call.lines.add(i);
			calls.set(b.id, call);
		}
		before.set(container, { at, text: null });
	};

	const user = (line: TranscriptLine, content: string | ContentBlock[] | undefined, i: number, at: number) => {
		const container = containerOf(line);
		const said: string[] = [];
		for (const b of Array.isArray(content) ? content : []) {
			if (b.type !== "tool_result") {
				if (b.text) said.push(b.text);
				continue;
			}
			const text = contentText(b.content);
			said.push(text);
			const call = b.tool_use_id ? calls.get(b.tool_use_id) : undefined;
			if (!call) continue;
			call.lines.add(i);
			call.error = Boolean(b.is_error);
			const turn = call.parent;
			if (turn) turn.end = Math.max(turn.end, at);
			// A background subagent's first result only says that it started: its notification ends it.
			if (call.background && !call.error) continue;
			call.open = false;
			call.end = at;
			call.output = text;
		}
		if (typeof content === "string") said.push(content);
		if (container !== stage) container.lines.add(i);
		const earlier = before.get(container)?.text;
		before.set(container, { at, text: [earlier, ...said].filter(Boolean).join("\n") || null });
	};

	lines.forEach((raw, i) => {
		const line = TranscriptLine.safeParse(raw).data;
		if (!line) return;
		const at = time(line) ?? last;
		last = Math.max(last, at);
		const content = line.message?.content;
		if (line.type === "feanor.stage") {
			stage.input = line.prompt ?? null;
			stage.lines.add(i);
			before.set(stage, { at, text: stage.input });
		} else if (line.type === "assistant") assistant(line, Array.isArray(content) ? content : content ? [{ type: "text", text: content }] : [], i, at);
		else if (line.type === "user") user(line, content, i, at);
		else if (line.type === "result") {
			result = line;
			stage.lines.add(i);
		} else if (line.type === "system" && line.tool_use_id) {
			const call = calls.get(line.tool_use_id);
			// Shell commands have the same lines, but a tool call ends at its result.
			if (call?.type !== "subagent") return;
			if (line.subtype === "task_started") call.background = line.is_backgrounded === true;
			if (line.subtype === "task_notification") {
				call.open = false;
				call.end = at;
				call.error = line.status !== undefined && line.status !== "completed";
				call.output = line.summary ?? call.output;
				call.lines.add(i);
			}
		}
	});
	// TypeScript doesn't see the assignment inside the callback; the cast only restores the declared type.
	const final = result as TranscriptLine | null;

	// Tokens and cost, by request. A request that was retried has one event per attempt.
	const seen = new Set<number>();
	const events = requests.filter((r) => r.sequence === null || (!seen.has(r.sequence) && seen.add(r.sequence)));
	const byRequest = new Map<string, ApiRequest[]>();
	for (const e of events) if (e.request_id) byRequest.set(e.request_id, [...(byRequest.get(e.request_id) ?? []), e]);
	const matched = new Set<ApiRequest>();
	let complete = events.length > 0;
	for (const [turn, id] of requestOf) {
		const own = (id && byRequest.get(id)) || [];
		if (!own.length) {
			complete = false;
			continue;
		}
		for (const e of own) matched.add(e);
		Object.assign(turn, sumTokens(own));
		turn.cost = sum(own.map((e) => e.cost_usd));
		if (turn.cost === null) complete = false;
		turn.start = Math.max(header.started_at, Math.min(...own.map((e) => e.ended_at - e.duration_ms)));
		turn.end = Math.max(turn.end, ...own.map((e) => e.ended_at));
	}
	for (const e of events) last = Math.max(last, e.ended_at);

	// Ends: the stage's, then anything still open, then each subagent around the turns inside it.
	stage.end = Math.max(header.started_at, header.ended_at ?? last);
	for (const d of drafts) if (d.open) d.end = stage.end;
	for (const d of drafts.toReversed()) if (d.type === "subagent") d.end = Math.max(d.end, ...d.children.map((c) => c.end));

	// A subagent's totals: every turn inside it, at any depth. Children come after their parents.
	const inside = new Map<Draft, Draft[]>();
	for (const d of drafts.toReversed()) {
		const all = d.children.flatMap((c) => [...(c.type === "turn" ? [c] : []), ...(inside.get(c) ?? [])]);
		inside.set(d, all);
		if (d.type !== "subagent") continue;
		const made = all.filter((t) => requestOf.has(t));
		Object.assign(d, sumTokens(made));
		d.cost = sum(made.map((t) => t.cost));
	}

	// The stage's: its last result line has the running cost, and `modelUsage` the running tokens. A
	// stage that was cut off adds up its requests, when none is missing.
	const spent = sum(events.map((e) => e.cost_usd));
	const total = final?.total_cost_usd ?? null;
	if (header.status) stage.cost = total ?? (complete ? spent : null);
	else stage.cost = complete && spent !== null ? Math.max(total ?? 0, spent) : null;
	const models = final && header.status && final.modelUsage ? Object.values(final.modelUsage) : [];
	const reported = sumTokens(
		models.map((m) => ({
			input_tokens: m.inputTokens ?? null,
			cache_read_tokens: m.cacheReadInputTokens ?? null,
			cache_write_tokens: m.cacheCreationInputTokens ?? null,
			output_tokens: m.outputTokens ?? null,
		})),
	);
	Object.assign(stage, complete ? sumTokens(events) : reported);
	if (final) stage.output = final.result ?? null;

	// Requests of no turn. With every turn's cost known it is what is left of the total, so the parts
	// add up; otherwise it is only what was seen.
	const inTurns = sum([...requestOf.keys()].map((t) => t.cost)) ?? 0;
	const other = events.length ? sum([0, ...events.filter((e) => !matched.has(e)).map((e) => e.cost_usd)]) : null;
	const other_cost_usd = complete && stage.cost !== null ? cents(Math.max(0, stage.cost - inTurns)) : other;

	const seq = new Map(drafts.map((d, i) => [d, i]));
	const spans = drafts.slice(0, maxSpans).map(
		(d, i): Span => ({
			seq: i,
			parent: d.parent ? (seq.get(d.parent) ?? 0) : null,
			type: d.type,
			name: d.name,
			ref: d.ref,
			started_at: d.start,
			duration_ms: Math.max(0, d.end - d.start),
			model: d.model,
			input_tokens: d.input_tokens,
			cache_read_tokens: d.cache_read_tokens,
			cache_write_tokens: d.cache_write_tokens,
			output_tokens: d.output_tokens,
			cost_usd: d.cost === null ? null : cents(d.cost),
			error: d.error,
			input_preview: preview(d.input),
			output_preview: preview(d.output ?? thinking.get(d)),
			lines: [...d.lines],
		}),
	);
	return {
		trace: {
			id: header.id,
			issue: header.issue,
			run_id: header.run_id,
			stage: header.stage,
			model: header.model,
			status: header.status ?? "interrupted",
			started_at: stage.start,
			duration_ms: stage.end - stage.start,
			input_tokens: stage.input_tokens,
			cache_read_tokens: stage.cache_read_tokens,
			cache_write_tokens: stage.cache_write_tokens,
			output_tokens: stage.output_tokens,
			cost_usd: stage.cost === null ? null : cents(stage.cost),
			other_cost_usd,
			spans_dropped: drafts.length - spans.length,
		},
		spans,
	};
}
