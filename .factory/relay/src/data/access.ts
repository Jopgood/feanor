// Who may see which rows (specs/data-access-layer.md, behaviors 2–6). An `Access` is decided once
// per request, at the entry point: `userAccess` for `/api` (api.ts, from user-access.ts),
// `runAccess` for `/runner` (runner.ts), `systemAccess` for webhooks and the cron (index.ts) and
// for logging (log.ts). Every data function over a table with a `repo` column takes it first and
// applies `canSee` or a filter from here, so no route can forget it.
//
// This file reads nothing: it is imported by logging, which reaches no integration's module.
import { StatusError } from "../errors.ts";
import type { Access, RunAccess } from "../types/access.ts";
import type { Sql } from "../types/activity.ts";

/** A row the access can't see, read or written by name: 404 in `/api` and `/runner`, so whether it exists doesn't leak. */
export class AccessError extends StatusError {
	constructor() {
		super(404, "Not found.");
	}
}

/** The access for a webhook, the GitHub App install events, the cron or logging. `why` is for logs. */
export const systemAccess = (why: string): Access => ({ kind: "system", why });

/** The access for a runner call: its verified token's repository (lowercased) and run. */
export const runAccess = (caller: { repo: string; runId: string | null }): RunAccess => ({ kind: "run", repo: caller.repo.toLowerCase(), runId: caller.runId });

/**
 * Whether `access` sees a row of `repo` (no case), or, for a row with no repository, of `account`
 * (an integration account, such as a Linear workspace).
 */
export function canSee(access: Access, repo: string | null | undefined, account?: string | null): boolean {
	if (access.kind === "system") return true;
	if (access.kind === "run") return typeof repo === "string" && repo.toLowerCase() === access.repo;
	if (repo) return access.repos.some((r) => r.toLowerCase() === repo.toLowerCase());
	return typeof account === "string" && access.accounts.includes(account);
}

/** Throws `AccessError` unless `access` sees `repo`: every write by repository checks this first. */
export function mustSee(access: Access, repo: string | null | undefined, account?: string | null): void {
	if (!canSee(access, repo, account)) throw new AccessError();
}

const lowered = (repos: string[]) => JSON.stringify(repos.map((r) => r.toLowerCase()));

/**
 * The one filter for the `activity` table: a user's rows are those of their repositories, and rows
 * with no repository from one of their accounts; a run's are its repository's; the system's, all.
 * `activity.repo` is always stored lowercase (log.ts), so `repo IN` matches without case and keeps
 * the `(repo, issue, at)` index.
 */
export function accessWhere(access: Access): Sql {
	if (access.kind === "system") return { sql: "1 = 1", params: [] };
	if (access.kind === "run") return { sql: "repo = ?", params: [access.repo] };
	return {
		sql: "repo IN (SELECT value FROM json_each(?)) OR (repo IS NULL AND account IN (SELECT value FROM json_each(?)))",
		params: [lowered(access.repos), JSON.stringify(access.accounts)],
	};
}

/** The filter for a table whose rows all have a repository (`steps`, `budgets`, `installations`, `routes`, `task_origins`), on `column`, without case. */
export function repoWhere(access: Access, column = "repo"): Sql {
	if (access.kind === "system") return { sql: "1 = 1", params: [] };
	if (access.kind === "run") return { sql: `lower(${column}) = ?`, params: [access.repo] };
	return { sql: `lower(${column}) IN (SELECT value FROM json_each(?))`, params: [lowered(access.repos)] };
}
