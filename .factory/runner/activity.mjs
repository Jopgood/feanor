// Maps a stage's result to a Linear agent activity (specs/feanor-app.md).
// Shapes follow Linear's documented AgentActivity content types; unverified live.

const MAX = 9000;
const clip = (s) => (s.length > MAX ? `${s.slice(0, MAX)}…` : s);

/** PR links from stage outputs that the message doesn't already carry. */
function prLinks(outputs, message) {
	const pr = outputs?.pr;
	const urls = (Array.isArray(pr) ? pr : [pr]).filter((u) => typeof u === "string" && u.startsWith("http"));
	return urls.filter((u) => !message.includes(u));
}

/**
 * `{failed, next, message, outputs}` → `{type, body}`:
 * failure → error; a waiting stage → elicitation; the final handoff → response;
 * anything between → thought.
 */
export function activityFor({ failed = false, next, message = "", outputs } = {}) {
	if (failed) return { type: "error", body: clip(message || "The stage failed.") };
	if (next === "wait") return { type: "elicitation", body: clip(message) };
	if (next === "end") {
		const links = prLinks(outputs, message).map((u) => `- ${u}`).join("\n");
		return { type: "response", body: clip(links ? `${message}\n\n${links}` : message) };
	}
	return { type: "thought", body: clip(message) };
}
