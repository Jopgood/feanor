// The integration IDs of a task's activity rows, for callers that know only its repository and
// tracking issue: the runner's rows and a pull request review's dispatch.
import { taskRef } from "./data/activity.ts";
import { agentSessionOf } from "./data/sessions.ts";
import type { Access } from "./types/access.ts";
import type { ActivityIds } from "./types/activity.ts";
import type { Env } from "./types/env.ts";

/** The IDs the relay already holds for a task's integration: its Linear session, else GitHub. */
export async function taskIds(env: Env, access: Access, repo: string, issue: number): Promise<ActivityIds> {
	const session = await agentSessionOf(access, env.DB, repo, issue);
	if (!session) return { integration: "github" };
	// The identifier and workspace are on the task's earlier rows (its webhook and dispatch).
	const known = await taskRef(access, env.DB, repo, issue);
	return {
		integration: "linear",
		external_session: session.agent_session_id ?? null,
		external_ref: known?.external_ref ?? null,
		account: known?.account ?? null,
	};
}
