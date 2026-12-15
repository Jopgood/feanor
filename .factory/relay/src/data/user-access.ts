// A console user's access (specs/data-access-layer.md, behavior 1): the repositories they can see
// and their integration accounts, decided once per `/api` request (api.ts). Deciding it reads only
// `installations` and GitHub, never an integration's table.
import { parse, SchemaError } from "../../../runner/schemas/parse.ts";
import { decrypt } from "../crypto.ts";
import { signInAgain, StatusError } from "../errors.ts";
import { errorData, log } from "../log.ts";
import type { ConsoleSession } from "../schemas/cookies.ts";
import { RepoPermissions } from "../schemas/github.ts";
import type { UserAccess } from "../types/access.ts";
import type { Env } from "../types/env.ts";
import type { FetchFn } from "../types/fetch.ts";
import { canSee } from "./access.ts";
import { installedRepos } from "./installations.ts";

export const VISIBLE_TTL_MS = 60_000;
const GH = { Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" };

const visible = new Map<number, { at: number; repos: string[] }>(); // user id → { at, repos }
export const clearVisibleCache = (): void => visible.clear();
/** Drops one user's cached repositories, so the next request checks them again (a repository just added). */
export const forgetVisible = (userId: number): void => {
	visible.delete(userId);
};

/**
 * The repositories the user can see: the GitHub App is installed on them (`installations`), and the
 * user's own token can push to them. Cached per user for 60 seconds, so revoked access stops within
 * a minute.
 */
export async function visibleRepos(
	env: Env,
	user: Pick<ConsoleSession, "id" | "tok">,
	fetchImpl: FetchFn = fetch,
	now: number = Date.now(),
	ctx?: ExecutionContext,
): Promise<string[]> {
	const hit = visible.get(user.id);
	if (hit && now - hit.at < VISIBLE_TTL_MS) return hit.repos;
	const installed = await installedRepos(env.DB);
	const token = await decrypt(env.TOKEN_ENCRYPTION_KEY, user.tok);
	const checked = await Promise.all(
		installed.map(async (repo) => {
			try {
				const r = await fetchImpl(`https://api.github.com/repos/${repo}`, {
					headers: { ...GH, Authorization: `Bearer ${token}` },
				});
				if (r.status === 401) throw signInAgain();
				if (!r.ok) return null;
				const d = parse(RepoPermissions, await r.json().catch(() => ({})), `GitHub repository ${repo}`);
				// Write access, not just read: a public repository is readable by every GitHub user,
				// and the console can reply, approve, retry and stop tasks with the App's token.
				const p = d.permissions ?? {};
				return p.push || p.maintain || p.admin ? repo : null;
			} catch (e) {
				if (e instanceof StatusError) throw e;
				if (e instanceof SchemaError)
					log(env, ctx, { level: "warn", source: "console", kind: "error", outcome: "failed", repo, message: `GitHub's answer for ${repo} didn't parse`, data: errorData("visible repos", e) });
				return null;
			}
		}),
	);
	const repos = checked.filter((r) => r !== null);
	visible.set(user.id, { at: now, repos });
	return repos;
}

/**
 * The access for one `/api` request: the session's login, its visible repositories, and its
 * accounts, which today are the Linear workspace from Connect Linear, or none.
 */
export async function userAccess(
	env: Env,
	session: ConsoleSession,
	fetchImpl: FetchFn = fetch,
	now: number = Date.now(),
	ctx?: ExecutionContext,
): Promise<UserAccess> {
	return { kind: "user", login: session.login, repos: await visibleRepos(env, session, fetchImpl, now, ctx), accounts: session.org ? [session.org] : [] };
}

/**
 * `access` again with `repo` when the App is installed on it but the cached list predates that (a
 * repository just added in Add a project). Unchanged, without asking GitHub, when the access already
 * sees `repo` or the App isn't installed on it.
 */
export async function withInstalledRepo(
	env: Env,
	session: ConsoleSession,
	access: UserAccess,
	repo: string,
	fetchImpl: FetchFn = fetch,
	now: number = Date.now(),
	ctx?: ExecutionContext,
): Promise<UserAccess> {
	if (canSee(access, repo) || !(await installedRepos(env.DB)).includes(repo.toLowerCase())) return access;
	forgetVisible(session.id);
	return userAccess(env, session, fetchImpl, now, ctx);
}
