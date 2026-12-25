// How a repository's connections read on the Integrations page and in Add a project.
import type { Account, Connection, Integration } from "@/data/integrations";

/** A scope's name, such as "Engineering / Editor", or its ID when the account no longer lists it. */
export function scopeName(account: Account | undefined, id: string): string {
	for (const s of account?.scopes ?? []) {
		if (s.id === id) return s.name;
		const child = s.children.find((c) => c.id === id);
		if (child) return `${s.name} / ${child.name}`;
	}
	return id;
}

/** The scope a connection has, as the form's two choices: the outer one, and the one inside it or "". */
export function splitScope(account: Account | undefined, id: string): { scope: string; child: string } {
	const outer = account?.scopes.find((s) => s.id === id || s.children.some((c) => c.id === id));
	return outer ? { scope: outer.id, child: outer.id === id ? "" : id } : { scope: "", child: "" };
}

/** What a connection is: where work is asked for, where events are posted, or both. */
export const direction = (c: Pick<Connection, "input" | "outputEvents">): string =>
	c.input ? (c.outputEvents.length ? "Input and output" : "Input") : "Output";

/** The events an output connection can be told about, in the relay's names, and how they read. */
export const OUTPUT_EVENTS = [
	{ id: "question", label: "Question asked" },
	{ id: "pull_request_ready", label: "Pull request ready" },
	{ id: "task_done", label: "Task done" },
	{ id: "task_failed", label: "Task failed" },
	{ id: "watchdog", label: "Task may be stuck" },
] as const;

/** A connection's chosen events in words. */
export const eventNames = (ids: readonly string[]): string => ids.map((id) => OUTPUT_EVENTS.find((e) => e.id === id)?.label ?? id).join(", ");

/** What an integration does here, in words. */
export function abilities(can: Integration["can"]): string[] {
	const all: [boolean, string][] = [
		[can.start, "Starts tasks"],
		[can.converse, "Questions and answers"],
		[can.attachments, "Images"],
		[can.steps, "Steps as sub-issues"],
		[can.output, "Posts events"],
	];
	return all.filter(([on]) => on).map(([, label]) => label);
}

/** One of an integration's sign-in pages, coming back to `path`. */
export const comeBack = (page: string, path: string): string => `${page}?${new URLSearchParams({ next: path })}`;
