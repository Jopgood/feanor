// Who a data call is for (specs/data-access-layer.md). Every function in src/data/ over a table with
// a `repo` column takes one as its first argument, so no read or write can skip the check.

export type Access =
	/** A console user, for one `/api` request: the repositories they can see and their integration accounts. */
	| { kind: "user"; login: string; repos: string[]; accounts: string[] }
	/** A runner call, from its verified OIDC token: the token's repository (lowercase) and Actions run. */
	| { kind: "run"; repo: string; runId: string | null }
	/** A webhook, the GitHub App install events or the cron, with why for logs. Sees every row. */
	| { kind: "system"; why: string };

/** A console user's access (`/api`). */
export type UserAccess = Extract<Access, { kind: "user" }>;
/** A runner call's access (`/runner`). */
export type RunAccess = Extract<Access, { kind: "run" }>;
