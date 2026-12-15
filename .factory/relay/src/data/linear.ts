// Linear's tables: `links` (a Linear team or project → a repository) and `workspaces` (each Linear
// workspace's app token, encrypted). Links take an access, by their repository or, for a console
// user, by their workspace being one of the user's accounts. Workspaces are credentials keyed by
// workspace, with no repository, so they take none. JOP-130 replaces this module.
import { all, first } from "../db.ts";
import { AnyRow, CountRow, LinkRow, OrgRow, RepoRow, WorkspaceRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import type { Sql } from "../types/activity.ts";
import { mustSee, repoWhere } from "./access.ts";

/** The links `access` sees: by repository, and for a user also those of their own Linear workspaces. */
function linkWhere(access: Access): Sql {
	const byRepo = repoWhere(access);
	if (access.kind !== "user") return byRepo;
	return { sql: `${byRepo.sql} OR linear_org_id IN (SELECT value FROM json_each(?))`, params: [...byRepo.params, JSON.stringify(access.accounts)] };
}

// ---------- links ----------

/** The Linear workspace `repo` is linked to, or null. */
export function linkedOrg(access: Access, db: D1Database, repo: string): Promise<{ linear_org_id: string } | null> {
	const scope = linkWhere(access);
	return first(OrgRow, db.prepare(`SELECT linear_org_id FROM links WHERE repo = ? AND (${scope.sql})`).bind(repo, ...scope.params), "links");
}

/** Every linked repository `access` sees, lowercase. */
export async function linkedRepos(access: Access, db: D1Database): Promise<string[]> {
	const scope = linkWhere(access);
	return (await all(RepoRow, db.prepare(`SELECT DISTINCT lower(repo) AS repo FROM links WHERE ${scope.sql}`).bind(...scope.params), "linked repositories")).map((r) => r.repo);
}

/** `repo`'s links in workspace `org`. */
export function linksOf(access: Access, db: D1Database, org: string, repo: string): Promise<LinkRow[]> {
	const scope = linkWhere(access);
	return all(
		LinkRow,
		db.prepare(`SELECT * FROM links WHERE linear_org_id = ? AND lower(repo) = ? AND (${scope.sql}) ORDER BY linear_team_id, linear_project_id`).bind(org, repo, ...scope.params),
		"links",
	);
}

/** How many links to `repo` are in workspaces other than `org` (all of them without one). Only a count leaves here. */
export async function otherOrgLinkCount(access: Access, db: D1Database, org: string | undefined, repo: string): Promise<number> {
	mustSee(access, repo);
	const row = await first(CountRow, db.prepare("SELECT count(*) AS n FROM links WHERE lower(repo) = ? AND linear_org_id != ?").bind(repo, org ?? ""), "links count");
	return row?.n ?? 0;
}

/** The repository a team (and project, `''` for the whole team) is linked to, or null. */
export function linkAt(access: Access, db: D1Database, org: string, team: string, project: string): Promise<{ repo: string } | null> {
	const scope = linkWhere(access);
	return first(
		RepoRow,
		db.prepare(`SELECT repo FROM links WHERE linear_org_id = ? AND linear_team_id = ? AND linear_project_id = ? AND (${scope.sql})`).bind(org, team, project, ...scope.params),
		"links",
	);
}

/**
 * The repository a Linear issue's work goes to: the link for its team and project, else the link
 * for its whole team. Null when neither is linked.
 */
export async function repoForTeam(access: Access, db: D1Database, org: string, team: string, project: string): Promise<string | null> {
	const scope = linkWhere(access);
	const row = await first(
		RepoRow,
		db.prepare(
			`SELECT repo FROM links WHERE linear_org_id = ? AND linear_team_id = ? AND linear_project_id IN (?, '') AND (${scope.sql})
			 ORDER BY linear_project_id DESC LIMIT 1`,
		).bind(org, team, project, ...scope.params),
		"links",
	);
	return row?.repo ?? null;
}

/** Links a team (and project) to `repo`, replacing the team's earlier link. */
export async function saveLink(access: Access, db: D1Database, org: string, team: string, project: string, repo: string): Promise<void> {
	mustSee(access, repo);
	await db
		.prepare(
			`INSERT INTO links (linear_org_id, linear_team_id, linear_project_id, repo) VALUES (?1,?2,?3,?4)
			 ON CONFLICT(linear_org_id, linear_team_id, linear_project_id) DO UPDATE SET repo = ?4`,
		)
		.bind(org, team, project, repo)
		.run();
}

/** Deletes `repo`'s links in workspace `org`; returns how many. */
export async function deleteLinks(access: Access, db: D1Database, org: string, repo: string): Promise<number> {
	mustSee(access, repo);
	const r = await db.prepare("DELETE FROM links WHERE linear_org_id = ? AND lower(repo) = ?").bind(org, repo).run();
	return Number(r.meta.changes ?? 0);
}

/** Deletes every link to `repos` (the App left them). */
export async function deleteRepoLinks(access: Access, db: D1Database, repos: string[]): Promise<void> {
	for (const repo of repos) mustSee(access, repo);
	await Promise.all(repos.map((repo) => db.prepare("DELETE FROM links WHERE repo = ?").bind(repo).run()));
}

/** Deletes the links to every repository under installation `id` that `access` sees (the App was uninstalled). */
export async function deleteInstallationLinks(access: Access, db: D1Database, id: number): Promise<void> {
	const scope = repoWhere(access);
	await db.prepare(`DELETE FROM links WHERE repo IN (SELECT repo FROM installations WHERE github_installation_id = ?) AND (${scope.sql})`).bind(id, ...scope.params).run();
}

/** Deletes workspace `org`'s links that `access` sees (Linear revoked the app). */
export async function deleteWorkspaceLinks(access: Access, db: D1Database, org: string): Promise<void> {
	const scope = repoWhere(access);
	await db.prepare(`DELETE FROM links WHERE linear_org_id = ? AND (${scope.sql})`).bind(org, ...scope.params).run();
}

// ---------- workspaces ----------

/** A workspace's stored token row, or null when it hasn't added Feanor. */
export const workspaceRow = (db: D1Database, org: string | null): Promise<WorkspaceRow | null> =>
	first(WorkspaceRow, db.prepare("SELECT * FROM workspaces WHERE linear_org_id = ?").bind(org), "workspaces");

/** Whether workspace `org` has added Feanor. */
export const hasWorkspace = async (db: D1Database, org: string): Promise<boolean> =>
	(await first(AnyRow, db.prepare("SELECT 1 FROM workspaces WHERE linear_org_id = ?").bind(org), "workspaces")) !== null;

/** Up to two workspaces' IDs: enough to tell whether there is only one. */
export const someWorkspaces = async (db: D1Database): Promise<string[]> =>
	(await all(OrgRow, db.prepare("SELECT linear_org_id FROM workspaces LIMIT 2"), "workspaces")).map((r) => r.linear_org_id);

/** Stores a workspace's encrypted tokens; a missing app user ID keeps the stored one. */
export async function putWorkspace(
	db: D1Database,
	w: { org: string; appTokenEnc: string; refreshTokenEnc: string | null; appUserId: string | null; expiresAt: number | null },
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO workspaces (linear_org_id, app_token_enc, refresh_token_enc, app_user_id, expires_at)
			 VALUES (?1, ?2, ?3, ?4, ?5)
			 ON CONFLICT(linear_org_id) DO UPDATE SET app_token_enc = ?2, refresh_token_enc = ?3,
			   app_user_id = COALESCE(?4, app_user_id), expires_at = ?5`,
		)
		.bind(w.org, w.appTokenEnc, w.refreshTokenEnc, w.appUserId, w.expiresAt)
		.run();
}

/** Deletes workspace `org`'s stored token. */
export async function deleteWorkspace(db: D1Database, org: string): Promise<void> {
	await db.prepare("DELETE FROM workspaces WHERE linear_org_id = ?").bind(org).run();
}
