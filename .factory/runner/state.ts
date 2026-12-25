// Task state, kept in one hidden comment on the tracking issue.
// Side-effect free, so the runner and the console API (relay Worker) share it.
import { withOrigin } from "./legacy.ts";
import { parseOrNull } from "./schemas/parse.ts";
import { StoredTaskState, type TaskState } from "./schemas/state.ts";
import type { Log } from "./types/io.ts";
import type { SavedState, StateComment } from "./types/task.ts";

export const STATE_MARKER = "<!-- feanor-state";

/** The state in the first state comment, with the fields of an older one mapped into `origin`. None, or one that doesn't parse, reads as no state (logged). */
export function readState(comments: readonly StateComment[], log: Log = console.log): SavedState | null {
	const c = comments.find((c) => c.body?.startsWith(STATE_MARKER));
	if (!c?.body) return null;
	const json = c.body.slice(STATE_MARKER.length, c.body.indexOf("-->"));
	let data: unknown;
	try {
		data = JSON.parse(json);
	} catch (e) {
		log(`::warning::task state in comment ${c.id}: ${e instanceof Error ? e.message : String(e)}`);
		return null;
	}
	const state = parseOrNull(StoredTaskState, data, `task state in comment ${c.id}`, log);
	return state && { commentId: c.id, state: withOrigin(state) };
}

export function writeState(state: TaskState): string {
	// `--` can't appear inside an HTML comment; JSON-escape it.
	const json = JSON.stringify(state).replaceAll("--", "\\u002d\\u002d");
	return `${STATE_MARKER}${json}-->\n_Feanor task state. Stage: **${state.waiting ?? state.next}**._`;
}

/** state.runs entries are {url, stage}; older ones are plain URL strings. */
export function runEntries(state: TaskState): { url: string; stage: string | null }[] {
	return (state.runs ?? []).map((r) =>
		typeof r === "string" ? { url: r, stage: null } : r,
	);
}
