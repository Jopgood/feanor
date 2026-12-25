// The tables 0009_integrations.sql replaced: `workspaces`, `links` and `sessions`, which only Linear
// used. Nothing reads them. They are written beside the new tables for one release, so rolling back to
// the Worker before it loses no link, session or refreshed token. Each function returns the statements
// for the caller's batch. Drop this file, the tables and their triggers in a later release.
import type { ConnectionKey, Origin } from "../types/integration.ts";
import type { NewConnection } from "../types/connections.ts";

const isOld = (integration: string): boolean => integration === "linear";
/** A route's scope as the old key: the team, and the project or `''` for the whole team. */
const teamAndProject = (scope: string): [string, string] => {
	const at = scope.indexOf("/");
	return at < 0 ? [scope, ""] : [scope.slice(0, at), scope.slice(at + 1)];
};

export const putWorkspace = (db: D1Database, c: NewConnection): D1PreparedStatement[] =>
	isOld(c.integration)
		? [
				db
					.prepare(
						`INSERT INTO workspaces (linear_org_id, app_token_enc, refresh_token_enc, app_user_id, expires_at)
						 VALUES (?1, ?2, ?3, ?4, ?5)
						 ON CONFLICT(linear_org_id) DO UPDATE SET app_token_enc = ?2, refresh_token_enc = ?3,
						   app_user_id = COALESCE(?4, app_user_id), expires_at = ?5`,
					)
					.bind(c.account, c.secretEnc, c.refreshEnc, c.botUserId, c.expiresAt),
			]
		: [];

export const deleteWorkspace = (db: D1Database, key: ConnectionKey): D1PreparedStatement[] =>
	isOld(key.integration) ? [db.prepare("DELETE FROM workspaces WHERE linear_org_id = ?").bind(key.account)] : [];

export const putLink = (db: D1Database, key: ConnectionKey, scope: string, repo: string): D1PreparedStatement[] =>
	isOld(key.integration)
		? [
				db
					.prepare(
						`INSERT INTO links (linear_org_id, linear_team_id, linear_project_id, repo) VALUES (?1,?2,?3,?4)
						 ON CONFLICT(linear_org_id, linear_team_id, linear_project_id) DO UPDATE SET repo = ?4`,
					)
					.bind(key.account, ...teamAndProject(scope), repo),
			]
		: [];

/** The link for `scope`, whichever repository it is to. */
export const deleteLink = (db: D1Database, key: ConnectionKey, scope: string): D1PreparedStatement[] =>
	isOld(key.integration) ? [db.prepare("DELETE FROM links WHERE linear_org_id = ? AND linear_team_id = ? AND linear_project_id = ?").bind(key.account, ...teamAndProject(scope))] : [];

/** `repo` in lowercase; only the link for `scope` when there is one. */
export const deleteLinks = (db: D1Database, key: ConnectionKey, repo: string, scope: string | null): D1PreparedStatement[] => {
	if (!isOld(key.integration)) return [];
	if (scope === null) return [db.prepare("DELETE FROM links WHERE linear_org_id = ? AND lower(repo) = ?").bind(key.account, repo)];
	return [db.prepare("DELETE FROM links WHERE linear_org_id = ? AND lower(repo) = ? AND linear_team_id = ? AND linear_project_id = ?").bind(key.account, repo, ...teamAndProject(scope))];
};

export const deleteRepoLinks = (db: D1Database, repo: string): D1PreparedStatement => db.prepare("DELETE FROM links WHERE repo = ?").bind(repo);

/** `where` is the caller's access filter on `repo` (data/access.ts). */
export const deleteInstallationLinks = (db: D1Database, id: number, where: { sql: string; params: unknown[] }): D1PreparedStatement =>
	db.prepare(`DELETE FROM links WHERE repo IN (SELECT repo FROM installations WHERE github_installation_id = ?) AND (${where.sql})`).bind(id, ...where.params);

export const deleteWorkspaceLinks = (db: D1Database, key: ConnectionKey, where: { sql: string; params: unknown[] }): D1PreparedStatement[] =>
	isOld(key.integration) ? [db.prepare(`DELETE FROM links WHERE linear_org_id = ? AND (${where.sql})`).bind(key.account, ...where.params)] : [];

export const putSession = (db: D1Database, o: Origin & { ref: string }): D1PreparedStatement[] =>
	isOld(o.integration)
		? [
				db
					.prepare(
						`INSERT INTO sessions (linear_issue_id, repo, tracking_issue, agent_session_id) VALUES (?1,?2,?3,?4)
						 ON CONFLICT(linear_issue_id) DO UPDATE SET tracking_issue = ?3, agent_session_id = ?4`,
					)
					.bind(o.ref, o.repo.toLowerCase(), o.issue, o.session),
			]
		: [];
