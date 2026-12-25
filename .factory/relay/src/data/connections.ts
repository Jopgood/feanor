// `connections` (an integration's account and its token, encrypted) and `routes` (a scope in that
// account, such as a Linear team or project → a repository). Routes take an access, by their
// repository or, for a console user, by their account being one of the user's. Connections are
// credentials keyed by account, with no repository, so they take none. The tables these replaced are
// still written for one release (old-tables.ts).
import { all, first } from "../db.ts";
import { AccountRow, ConnectionRow, CountRow, RepoRow, RouteRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import type { Sql } from "../types/activity.ts";
import type { NewConnection } from "../types/connections.ts";
import type { Connection, ConnectionKey } from "../types/integration.ts";
import { mustSee, repoWhere } from "./access.ts";
import * as old from "./old-tables.ts";

/** A connection's `id`. The migration and its triggers build the same one in SQL. */
export const connectionId = ({ integration, account }: ConnectionKey): string => `${integration}:${account}`;

/** The routes `access` sees: by repository, and for a user also those of their own accounts. */
function routeWhere(access: Access): Sql {
	const byRepo = repoWhere(access);
	if (access.kind !== "user") return byRepo;
	return {
		sql: `${byRepo.sql} OR connection_id IN (SELECT id FROM connections WHERE account IN (SELECT value FROM json_each(?)))`,
		params: [...byRepo.params, JSON.stringify(access.accounts)],
	};
}

// ---------- routes ----------

/** The account of `integration` that starts tasks in `repo`, or null. */
export async function routedAccount(access: Access, db: D1Database, integration: string, repo: string): Promise<string | null> {
	const scope = routeWhere(access);
	const row = await first(
		AccountRow,
		db
			.prepare(
				`SELECT account FROM routes JOIN connections ON id = connection_id
				 WHERE integration = ? AND input = 1 AND repo = ? AND (${scope.sql}) ORDER BY routes.rowid LIMIT 1`,
			)
			.bind(integration, repo, ...scope.params),
		"routes",
	);
	return row?.account ?? null;
}

/** Every repository `access` sees that a connection starts tasks in, lowercase. */
export async function routedRepos(access: Access, db: D1Database): Promise<string[]> {
	const scope = routeWhere(access);
	return (await all(RepoRow, db.prepare(`SELECT DISTINCT lower(repo) AS repo FROM routes WHERE input = 1 AND (${scope.sql})`).bind(...scope.params), "routed repositories")).map((r) => r.repo);
}

/** `repo`'s routes from one account. */
export function routesOf(access: Access, db: D1Database, from: ConnectionKey, repo: string): Promise<RouteRow[]> {
	const scope = routeWhere(access);
	return all(
		RouteRow,
		db.prepare(`SELECT scope, repo FROM routes WHERE connection_id = ? AND input = 1 AND lower(repo) = ? AND (${scope.sql}) ORDER BY scope`).bind(connectionId(from), repo, ...scope.params),
		"routes",
	);
}

/** How many routes to `repo` are from other accounts of the integration (all of them without `account`). Only a count leaves here. */
export async function otherAccountRoutes(access: Access, db: D1Database, integration: string, account: string | undefined, repo: string): Promise<number> {
	mustSee(access, repo);
	const row = await first(
		CountRow,
		db
			.prepare("SELECT count(*) AS n FROM routes JOIN connections ON id = connection_id WHERE lower(repo) = ? AND input = 1 AND integration = ? AND account != ?")
			.bind(repo, integration, account ?? ""),
		"routes count",
	);
	return row?.n ?? 0;
}

/** The repository a request goes to: the route of the first of `scopes` that has one (the most specific first), or null. */
export async function repoForScope(access: Access, db: D1Database, from: ConnectionKey, scopes: string[]): Promise<string | null> {
	const scope = routeWhere(access);
	const row = await first(
		RepoRow,
		db
			.prepare(
				`SELECT repo FROM routes JOIN json_each(?) AS wanted ON wanted.value = scope
				 WHERE connection_id = ? AND input = 1 AND (${scope.sql}) ORDER BY wanted.key LIMIT 1`,
			)
			.bind(JSON.stringify(scopes), connectionId(from), ...scope.params),
		"routes",
	);
	return row?.repo ?? null;
}

/** Sends a scope's requests to `repo`, replacing the scope's earlier route. */
export async function saveRoute(access: Access, db: D1Database, from: ConnectionKey, scope: string, repo: string): Promise<void> {
	mustSee(access, repo);
	await db.batch([
		db
			.prepare("INSERT INTO routes (connection_id, scope, repo) VALUES (?1, ?2, ?3) ON CONFLICT(connection_id, scope) DO UPDATE SET repo = ?3")
			.bind(connectionId(from), scope, repo),
		...old.putLink(db, from, scope, repo),
	]);
}

/** Deletes `repo`'s routes from one account; returns how many. */
export async function deleteRoutes(access: Access, db: D1Database, from: ConnectionKey, repo: string): Promise<number> {
	mustSee(access, repo);
	const [r] = await db.batch([
		db.prepare("DELETE FROM routes WHERE connection_id = ? AND lower(repo) = ?").bind(connectionId(from), repo),
		...old.deleteLinks(db, from, repo),
	]);
	return Number(r?.meta.changes ?? 0);
}

/** Deletes every route to `repos` (the App left them). */
export async function deleteRepoRoutes(access: Access, db: D1Database, repos: string[]): Promise<void> {
	for (const repo of repos) mustSee(access, repo);
	if (repos.length) await db.batch(repos.flatMap((repo) => [db.prepare("DELETE FROM routes WHERE repo = ?").bind(repo), old.deleteRepoLinks(db, repo)]));
}

/** Deletes the routes to every repository under installation `id` that `access` sees (the App was uninstalled). */
export async function deleteInstallationRoutes(access: Access, db: D1Database, id: number): Promise<void> {
	const scope = repoWhere(access);
	await db.batch([
		db.prepare(`DELETE FROM routes WHERE repo IN (SELECT repo FROM installations WHERE github_installation_id = ?) AND (${scope.sql})`).bind(id, ...scope.params),
		old.deleteInstallationLinks(db, id, scope),
	]);
}

/** Deletes an account's routes that `access` sees (the integration revoked the app). */
export async function deleteAccountRoutes(access: Access, db: D1Database, from: ConnectionKey): Promise<void> {
	const scope = repoWhere(access);
	await db.batch([
		db.prepare(`DELETE FROM routes WHERE connection_id = ? AND (${scope.sql})`).bind(connectionId(from), ...scope.params),
		...old.deleteWorkspaceLinks(db, from, scope),
	]);
}

// ---------- connections ----------

/** A connection's stored row with its encrypted tokens, or null when the account hasn't added Feanor. */
export const connectionRow = (db: D1Database, key: ConnectionKey): Promise<ConnectionRow | null> =>
	first(ConnectionRow, db.prepare("SELECT * FROM connections WHERE id = ?").bind(connectionId(key)), "connections");

/** The connection without its tokens, or null when the account hasn't added Feanor. */
export async function findConnection(db: D1Database, { integration, account }: ConnectionKey): Promise<Connection | null> {
	const id = connectionId({ integration, account });
	const row = await first(AccountRow, db.prepare("SELECT account FROM connections WHERE id = ?").bind(id), "connections");
	return row && { id, integration, account };
}

/** Up to two of an integration's accounts: enough to tell whether there is only one. */
export const someAccounts = async (db: D1Database, integration: string): Promise<string[]> =>
	(await all(AccountRow, db.prepare("SELECT account FROM connections WHERE integration = ? LIMIT 2").bind(integration), "connections")).map((r) => r.account);

/** Stores an account's encrypted tokens; a missing bot user ID keeps the stored one. */
export async function putConnection(db: D1Database, c: NewConnection): Promise<void> {
	await db.batch([
		db
			.prepare(
				`INSERT INTO connections (id, integration, account, secret_enc, refresh_enc, bot_user_id, expires_at)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
				 ON CONFLICT(id) DO UPDATE SET secret_enc = ?4, refresh_enc = ?5, bot_user_id = COALESCE(?6, bot_user_id), expires_at = ?7`,
			)
			.bind(connectionId(c), c.integration, c.account, c.secretEnc, c.refreshEnc, c.botUserId, c.expiresAt),
		...old.putWorkspace(db, c),
	]);
}

/** Deletes an account's stored tokens, and any route left. */
export async function deleteConnection(db: D1Database, key: ConnectionKey): Promise<void> {
	await db.batch([db.prepare("DELETE FROM connections WHERE id = ?").bind(connectionId(key)), ...old.deleteWorkspace(db, key)]);
}
