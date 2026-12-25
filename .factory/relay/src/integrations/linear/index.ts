// Linear as an integration (src/types/integration.ts): tasks start from agent sessions, and their
// questions and results are activities in that session. The rest of this folder is reached only
// through here.
import type { Access } from "../../types/access.ts";
import type { Env } from "../../types/env.ts";
import type { Flag, Integration, IntegrationTask } from "../../types/integration.ts";
import { webhook } from "./agent.ts";
import { attachment } from "./attachment.ts";
import { postActivity } from "./client.ts";
import { agentConfig, LINEAR, workspaceFor } from "./config.ts";
import { finishIdentify, finishInstall, startIdentify, startInstall } from "./connect.ts";
import { reread } from "./issue.ts";
import { post } from "./post.ts";
import { accountName, scopes } from "./scopes.ts";
import { mirrorSteps } from "./sub-issues.ts";

/** A Linear issue identifier, such as JOP-121. */
const IDENTIFIER = /^[A-Z][A-Z0-9]*-\d+$/;
const ISSUE_URL = /^https:\/\/linear\.app\/[\w-]+\/issue\/([A-Z][A-Z0-9]*-\d+)(?:[/?#]\S*)?$/;

export const linear: Integration = {
	name: LINEAR,
	displayName: "Linear",
	recommended: true,
	can: { start: true, converse: true, output: false, steps: true, attachments: true, reread: true },
	webhook,
	connect: { start: startInstall, callback: finishInstall },
	identify: { start: startIdentify, callback: finishIdentify },
	scopes,
	scopeNames: { scope: "Team", child: "Project", whole: "The whole team" },
	accountName,
	post,
	mirrorSteps,
	attachment,
	reread,
	describe(row) {
		const url = row.url ?? "";
		const linked = ISSUE_URL.exec(url)?.[1];
		if (linked) return { label: linked, url };
		const ref = row.external_ref;
		if (!ref || !IDENTIFIER.test(ref)) return null;
		// A Linear issue URL names the workspace's URL key, which a row doesn't carry.
		return { label: ref, url: null };
	},
	/** An error activity on the task's agent session, which ends "Thinking…". */
	async notify(env: Env, access: Access, task: IntegrationTask, flag: Flag): Promise<void> {
		const session = task.external_session;
		if (!session) throw new Error("the task has no Linear agent session");
		// A task whose repository was disconnected from its workspace is told only in the console.
		const org = task.repo ? await workspaceFor(env, access, { repo: task.repo, account: task.account }) : (task.account ?? null);
		const cfg = org ? await agentConfig(env, org) : null;
		if (!cfg?.appToken) throw new Error("no Linear workspace token for this task");
		await postActivity(cfg.appToken, session, { type: "error", body: flag.message });
	},
};
