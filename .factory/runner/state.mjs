// Task state, kept in one hidden comment on the tracking issue.
// Side-effect free, so the runner and the console API (relay Worker) share it.
export const STATE_MARKER = "<!-- feanor-state";

export function readState(comments) {
	const c = comments.find((c) => c.body?.startsWith(STATE_MARKER));
	if (!c) return null;
	const json = c.body.slice(STATE_MARKER.length, c.body.indexOf("-->"));
	return { commentId: c.id, state: JSON.parse(json) };
}

export function writeState(state) {
	// `--` can't appear inside an HTML comment; JSON-escape it.
	const json = JSON.stringify(state).replaceAll("--", "\\u002d\\u002d");
	return `${STATE_MARKER}${json}-->\n_Feanor task state. Stage: **${state.waiting ?? state.next}**._`;
}

/** state.runs entries are {url, stage}; older ones are plain URL strings. */
export function runEntries(state) {
	return (state.runs ?? []).map((r) =>
		typeof r === "string" ? { url: r, stage: null } : r,
	);
}
