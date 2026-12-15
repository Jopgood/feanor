// GitHub Issues as an integration (src/types/integration.ts): a row's label is `owner/name#issue`,
// linked to the tracking issue, and a watchdog flag is a comment on that issue.
import { installationToken } from "../config.ts";
import type { Access } from "../types/access.ts";
import type { Env } from "../types/env.ts";
import type { Flag, Integration, IntegrationTask } from "../types/integration.ts";

export const github: Integration = {
	name: "github",
	describe(row) {
		if (!row.repo || !row.issue) return null;
		return { label: `${row.repo}#${row.issue}`, url: `https://github.com/${row.repo}/issues/${row.issue}` };
	},
	async notify(env: Env, access: Access, task: IntegrationTask, flag: Flag): Promise<void> {
		const { repo, issue } = task;
		if (!repo || !issue) throw new Error("the task has no tracking issue");
		const token = await installationToken(env, access, repo);
		const r = await fetch(`https://api.github.com/repos/${repo}/issues/${issue}/comments`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/vnd.github+json",
				"Content-Type": "application/json",
				"User-Agent": "feanor-relay",
			},
			body: JSON.stringify({ body: `**Feanor · watchdog**\n\n${flag.message}` }),
		});
		if (!r.ok) throw new Error(`comment on ${repo}#${issue}: ${r.status}`);
	},
};
