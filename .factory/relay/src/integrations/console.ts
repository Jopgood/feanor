// The console as an integration (src/types/integration.ts): the place that always works, so it is
// always registered. The runner keeps a task's thread in its state, and the console reads it there, so
// telling the console something sends nothing.
import type { Integration } from "../types/integration.ts";

export const console_: Integration = {
	name: "console",
	displayName: "Console",
	can: { start: false, converse: true, output: false, steps: false, attachments: false, reread: false },
	/** Nothing to send: the message is already an entry in the task's thread. */
	async post() {},
	describe(row) {
		return row.repo && row.issue ? { label: `${row.repo}#${row.issue}`, url: null } : null;
	},
	/** Nothing to send: the flag's own row is in the Activity view, which badges it. */
	async notify() {},
};
