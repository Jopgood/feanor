// A span's full input and output, read from the transcript lines the runner named for it
// (specs/run-traces.md, Console). It mirrors how `.factory/runner/spans.ts` makes the previews. Pure:
// it returns text and images for the page to show, and never HTML.
import type { Span } from "../data/traces.ts";
import { ContentBlock, TranscriptLine } from "./schemas/transcript.ts";

export type ContentPart =
	| { kind: "text"; label: string | null; text: string }
	/** `src` is a data URL of one of `IMAGE_TYPES`. */
	| { kind: "image"; label: string | null; src: string };

export interface SpanContent {
	input: ContentPart[];
	output: ContentPart[];
}

/** The images that are shown. Any other, such as SVG, which can hold a script, is a line of text. */
const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Longer text is cut, with "Show all". In characters: the same as bytes for plain English and code. */
export const MAX_TEXT = 100 * 1024;

/** The first `MAX_TEXT` characters, not ending in half a character, and how many are left out. */
export function cutText(text: string): { shown: string; left: number } {
	if (text.length <= MAX_TEXT) return { shown: text, left: 0 };
	const shown = text.slice(0, MAX_TEXT).replace(/[\ud800-\udbff]$/, "");
	return { shown, left: text.length - shown.length };
}

const textPart = (text: string, label: string | null = null): ContentPart[] => (text ? [{ kind: "text", label, text }] : []);
const json = (v: unknown): string => JSON.stringify(v, null, 2) ?? "";

function imagePart(source: ContentBlock["source"]): ContentPart[] {
	const type = source?.media_type ?? "";
	const data = source?.data ?? "";
	// By default the runner has replaced the data with a note of its type and size.
	if (data.startsWith("[")) return textPart(data, "Image");
	if (source?.type !== "base64" || !IMAGE_TYPES.has(type) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return textPart(`[not shown: ${type || "image"}]`, "Image");
	return [{ kind: "image", label: null, src: `data:${type};base64,${data}` }];
}

/** The content of a message or a `tool_result`: text, images, and anything else as JSON. */
function contentParts(content: unknown): ContentPart[] {
	if (content === undefined || content === null) return [];
	if (typeof content === "string") return textPart(content);
	if (!Array.isArray(content)) return textPart(json(content));
	return content.flatMap((raw: unknown) => {
		const block = ContentBlock.safeParse(raw).data;
		if (block?.type === "text") return textPart(block.text ?? "");
		if (block?.type === "image") return imagePart(block.source);
		return textPart(json(raw));
	});
}

/** A tool's input: each field on its own, so a command or a file reads as it was written. */
function inputParts(input: unknown): ContentPart[] {
	if (typeof input !== "object" || input === null || Array.isArray(input)) return input === undefined ? [] : textPart(typeof input === "string" ? input : json(input));
	const fields = Object.entries(input).flatMap(([key, v]) => textPart(typeof v === "string" ? v : json(v), key));
	return fields.length ? fields : textPart(json(input));
}

/** One transcript line, or null when it isn't there or has no shape read here. */
function lineAt(lines: readonly string[], i: number): TranscriptLine | null {
	try {
		const raw: unknown = JSON.parse(lines[i] ?? "");
		return TranscriptLine.safeParse(raw).data ?? null;
	} catch {
		return null;
	}
}

const blocks = (line: TranscriptLine): ContentBlock[] => {
	const content = line.message?.content;
	return typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
};

/** What a turn answered: everything its container was told since its previous turn, or else the container's own prompt. */
function turnInput(lines: readonly string[], span: Span, parent: Span | null): ContentPart[] {
	const container = parent?.type === "subagent" ? parent.ref : null;
	const said: ContentPart[][] = [];
	// Never past the transcript's end, nor from nowhere: a turn with no lines has `Infinity` as its first.
	for (let i = Math.min(lines.length, ...span.lines) - 1; i >= 0 && span.lines.length > 0; i--) {
		const line = lineAt(lines, i);
		if (!line) continue;
		if (line.type === "feanor.stage" && container === null) {
			said.push(textPart(line.prompt ?? ""));
			break;
		}
		if ((line.parent_tool_use_id ?? null) !== container) continue;
		if (line.type === "assistant") break;
		if (line.type === "user") said.push(blocks(line).flatMap((b) => (b.type === "tool_result" ? contentParts(b.content) : contentParts([b]))));
	}
	const found = said.toReversed().flat();
	return found.length || parent?.type !== "subagent" ? found : spanContent(lines, parent, null).input;
}

/** The span's input and output in full. A part that isn't in the transcript is empty. `parent` is the span it is in. */
export function spanContent(lines: readonly string[], span: Span, parent: Span | null): SpanContent {
	const own = span.lines.flatMap((i) => lineAt(lines, i) ?? []);
	if (span.type === "stage") {
		const result = own.findLast((l) => l.type === "result");
		return {
			input: textPart(own.find((l) => l.type === "feanor.stage")?.prompt ?? ""),
			output: textPart(result?.result ?? (result?.subtype ? `Ended with ${result.subtype}.` : "")),
		};
	}
	if (span.type === "turn") {
		const output = own.flatMap(blocks).flatMap((b) => {
			if (b.type === "thinking") return textPart(b.thinking ?? "", "Thinking");
			if (b.type === "tool_use") return textPart(json(b.input), `Calls ${b.name ?? "a tool"}`);
			return contentParts([b]);
		});
		return { input: turnInput(lines, span, parent), output };
	}
	const call = own.flatMap(blocks).find((b) => b.type === "tool_use" && b.id === span.ref);
	const results = own.flatMap(blocks).filter((b) => b.type === "tool_result" && b.tool_use_id === span.ref);
	// A background subagent's first result only says that it started; its report comes with its end.
	const report = own.findLast((l) => l.subtype === "task_notification" && l.tool_use_id === span.ref)?.summary;
	const returned = results.flatMap((b) => contentParts(b.content));
	// A foreground one has both the other way round, and its result is the whole report.
	const output = report !== undefined && (!returned.length || startedOnly(own, span)) ? textPart(report) : returned;
	return { input: inputParts(call?.input), output };
}

/** Whether a subagent's result came before its end was announced, so it isn't its report. */
function startedOnly(own: readonly TranscriptLine[], span: Span): boolean {
	const at = (found: (l: TranscriptLine) => boolean) => own.findIndex(found);
	return at((l) => blocks(l).some((b) => b.type === "tool_result" && b.tool_use_id === span.ref)) < at((l) => l.subtype === "task_notification" && l.tool_use_id === span.ref);
}
