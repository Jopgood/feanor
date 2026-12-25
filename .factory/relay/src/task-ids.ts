// The integration IDs of a task's activity rows, for callers that know only its repository and
// tracking issue: the runner's rows and a pull request review's dispatch.
import { taskRef } from "./data/activity.ts";
import { originOf } from "./data/origins.ts";
import type { Access } from "./types/access.ts";
import type { ActivityIds } from "./types/activity.ts";
import type { Env } from "./types/env.ts";

/** The IDs the relay already holds for a task's origin, such as its Linear session, else GitHub. */
export async function taskIds(env: Env, access: Access, repo: string, issue: number): Promise<ActivityIds> {
	const origin = await originOf(access, env.DB, repo, issue);
	if (!origin) return { integration: "github" };
	// The item's name for people and its account are on the task's earlier rows (its webhook and dispatch).
	const known = await taskRef(access, env.DB, repo, issue);
	return {
		integration: origin.integration,
		external_session: origin.session,
		external_ref: known?.external_ref ?? null,
		account: known?.account ?? null,
	};
}
