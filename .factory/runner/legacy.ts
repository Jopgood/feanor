// What the runner wrote and was sent before tasks had an `origin` (specs/integrations.md, step 2), read
// as what replaced it: the Linear fields of a saved task state, and the `linear-agent` and `console-*`
// dispatches of runs that started before the change. The only file of the runner that knows Linear.
// Side-effect free: the relay reads states through it too.
import { ConsolePayload, LinearAgentPayload } from "./schemas/github.ts";
import { parse } from "./schemas/parse.ts";
import type { StoredTaskState, TaskOrigin, TaskState } from "./schemas/state.ts";
import type { TaskEvent } from "./types/task.ts";

const LINEAR = "linear";

/** Linear upload URLs (attached images and files) in some text, deduplicated. */
export function linearUploads(text: string): string[] {
	return [...new Set(text.match(/https:\/\/uploads\.linear\.app\/[^\s)"'<>\]]+/g))];
}

const linearOrigin = (ref: string, session: string | null | undefined): TaskOrigin => ({
	integration: LINEAR,
	displayName: "Linear",
	can: { converse: true, reread: true, steps: true },
	ref,
	session: session ?? null,
	thread: null,
});

/** A Linear task's issue ID, for the step records' `linear` column, which every relay requires. */
export const linearRef = (origin: TaskOrigin | null | undefined): string | null => (origin?.integration === LINEAR ? (origin.ref ?? null) : null);

/** A stored state with its old Linear fields as its `origin`. A task without them came from GitHub, and has nothing to map. */
export function withOrigin(stored: StoredTaskState): TaskState {
	const { linear, linearDescription, linearThread, agentSession, ...state } = stored;
	if (state.origin || !linear) return state;
	const attachments = linearUploads([state.request, ...(state.thread ?? []).map((m) => m.text)].join("\n"));
	return {
		...state,
		origin: {
			...linearOrigin(linear, agentSession),
			thread: linearThread ?? null,
			...(linearDescription != null && { description: linearDescription }),
			...(attachments.length && { attachments }),
		},
	};
}

const CONSOLE_KINDS: Record<string, TaskEvent["kind"]> = {
	"console-reply": "replied",
	"console-approve": "approved",
	"console-retry": "retry",
	"console-stop": "stop",
};

/** An old dispatch as the event it would be today, or null for a type that isn't one. */
export function legacyEvent(action: string, payload: unknown): TaskEvent | null {
	const source = `repository_dispatch ${action} payload`;
	if (action === "linear-agent") {
		const { issue, session, author, reply = "", action: created, linear: l } = parse(LinearAgentPayload, payload, source);
		return {
			issue,
			kind: created === "prompted" ? "replied" : "requested",
			origin: linearOrigin(l.id, session),
			author,
			text: reply,
			attachments: linearUploads(`${reply}\n${l.description}`),
			item: { label: l.identifier, url: l.url, title: l.title, description: l.description },
		};
	}
	const kind = CONSOLE_KINDS[action];
	if (!kind) return null;
	const p = parse(ConsolePayload, payload ?? {}, source);
	return { issue: Number(p.issue) || 0, kind, via: "console", author: p.actor ?? "", text: p.text ?? "", attachments: [], item: null };
}
