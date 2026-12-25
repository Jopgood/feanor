// Maps a stage's result to a message for the origin's conversation (`POST /runner/activity`). The relay
// hands it to the origin's integration. The types are named after Linear's agent activities, its first.
import type { Activity, ActivityOption, StageReport } from "./types/task.ts";

const MAX = 9000;
const clip = (s: string, max = MAX) => (s.length > max ? `${s.slice(0, max)}…` : s);

/** At most this many choices go with a question, each label at most `MAX_LABEL` characters. */
export const MAX_OPTIONS = 5;
export const MAX_LABEL = 80;
const MAX_VALUE = 2000;

/**
 * A question's choices, as the origin shows them: trimmed, without blanks or
 * repeated replies, capped at `MAX_OPTIONS`, in the given order (recommended first).
 * A missing label shows the reply.
 */
export function selectOptions(options: readonly { label?: string; reply?: string; value?: string }[] | null | undefined): ActivityOption[] {
	const seen = new Set<string>();
	const out: ActivityOption[] = [];
	for (const o of options ?? []) {
		const value = clip((o.reply ?? o.value ?? "").trim(), MAX_VALUE);
		if (!value || seen.has(value)) continue;
		seen.add(value);
		out.push({ label: clip((o.label ?? "").trim() || value, MAX_LABEL), value });
		if (out.length === MAX_OPTIONS) break;
	}
	return out;
}

/** PR links from stage outputs that the message doesn't already carry. */
function prLinks(outputs: StageReport["outputs"], message: string): string[] {
	const pr = outputs?.pr;
	const urls = (Array.isArray(pr) ? pr : [pr]).filter((u): u is string => typeof u === "string" && u.startsWith("http"));
	return urls.filter((u) => !message.includes(u));
}

/**
 * `{failed, next, message, outputs, options}` → `{type, body, options?}`:
 * failure → error; a waiting stage → elicitation, with its options as choices;
 * the final handoff → response; anything between → thought.
 */
export function activityFor({ failed = false, next, message = "", outputs, options }: StageReport = {}): Activity {
	if (failed) return { type: "error", body: clip(message || "The stage failed.") };
	if (next === "wait") {
		const choices = selectOptions(options);
		return { type: "elicitation", body: clip(message), ...(choices.length && { options: choices }) };
	}
	if (next === "end") {
		const links = prLinks(outputs, message).map((u) => `- ${u}`).join("\n");
		return { type: "response", body: clip(links ? `${message}\n\n${links}` : message) };
	}
	return { type: "thought", body: clip(message) };
}
