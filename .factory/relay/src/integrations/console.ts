// The console as an integration (src/types/integration.ts): the place that always works, so it is
// always registered. The runner keeps a task's thread in its state, and the console reads it there, so
// telling the console something sends nothing. Tasks start here from New task (new-task.ts), whose images
// it holds (uploads.ts).
import type { Integration } from "../types/integration.ts";
import { uploadAt } from "../uploads.ts";

export const console_: Integration = {
	name: "console",
	displayName: "Console",
	can: { start: true, converse: true, output: false, steps: false, attachments: true, reread: false },
	/** Nothing to send: the message is already an entry in the task's thread. */
	async post() {},
	attachment: ({ env, access }, origin, url) => uploadAt(env, access, origin.repo, url),
	describe(row) {
		return row.repo && row.issue ? { label: `${row.repo}#${row.issue}`, url: null } : null;
	},
	/** Nothing to send: the flag's own row is in the Activity view, which badges it. */
	async notify() {},
};
