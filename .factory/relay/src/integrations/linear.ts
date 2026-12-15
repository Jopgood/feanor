// Linear as an integration (src/types/integration.ts): a row's label is its issue identifier, and a
// watchdog flag is posted as an error activity on the task's agent session, which ends "Thinking…".
import { agentConfig, workspaceFor } from "../config.ts";
import { postActivity } from "../linear-agent.ts";
import type { Access } from "../types/access.ts";
import type { Env } from "../types/env.ts";
import type { Flag, Integration, IntegrationTask } from "../types/integration.ts";

/** A Linear issue identifier, such as JOP-121. */
const IDENTIFIER = /^[A-Z][A-Z0-9]*-\d+$/;

export const linear: Integration = {
	name: "linear",
	describe(row) {
		const ref = row.external_ref;
		if (!ref || !IDENTIFIER.test(ref)) return null;
		// A Linear issue URL names the workspace's URL key, which a row doesn't carry.
		return { label: ref, url: null };
	},
	async notify(env: Env, access: Access, task: IntegrationTask, flag: Flag): Promise<void> {
		const session = task.external_session;
		if (!session) throw new Error("the task has no Linear agent session");
		const org = task.account ?? (task.repo ? await workspaceFor(env, access, task.repo) : null);
		const cfg = org ? await agentConfig(env, org) : null;
		if (!cfg?.appToken) throw new Error("no Linear workspace token for this task");
		await postActivity(cfg.appToken, session, { type: "error", body: flag.message });
	},
};
