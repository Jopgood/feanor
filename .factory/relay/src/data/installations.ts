// The `installations` table: where the GitHub App is installed, one row per repository (lowercase),
// kept in step by the App's webhooks (github-app.ts).
import { first, all } from "../db.ts";
import { AnyRow, InstallationIdRow, RepoRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import type { Env } from "../types/env.ts";
import { mustSee, repoWhere, systemAccess } from "./access.ts";

/**
 * Every repository with the App installed. It takes no access: this is where a user's access
 * starts (`visibleRepos` in access.ts), before their push check, and nothing else calls it.
 */
export const installedRepos = async (db: D1Database): Promise<string[]> =>
	(await all(RepoRow, db.prepare("SELECT DISTINCT repo FROM installations ORDER BY repo"), "installed repositories")).map((r) => r.repo);

/** The installation on `repo`, or null when there is none or `access` can't see it. */
export async function installationId(access: Access, db: D1Database, repo: string): Promise<number | null> {
	const scope = repoWhere(access);
	const row = await first(
		InstallationIdRow,
		db.prepare(`SELECT github_installation_id AS id FROM installations WHERE repo = ? AND (${scope.sql})`).bind(repo.toLowerCase(), ...scope.params),
		"installations",
	);
	return row?.id ?? null;
}

/** Whether the App is installed on `repo` and `access` can see it. */
export async function isInstalled(access: Access, db: D1Database, repo: string): Promise<boolean> {
	const scope = repoWhere(access);
	const row = await first(AnyRow, db.prepare(`SELECT 1 AS x FROM installations WHERE repo = ? AND (${scope.sql})`).bind(repo.toLowerCase(), ...scope.params), "installations");
	return row !== null;
}

/**
 * The installation on Feanor's defaults repository (TEMPLATE_REPO), which every repository's
 * `.factory/` falls back to. Any request may read those files, so this takes no access; it reads
 * only that one repository, never one a caller names.
 */
export const defaultsInstallationId = (env: Env): Promise<number | null> =>
	installationId(systemAccess("feanor's defaults"), env.DB, env.TEMPLATE_REPO || "Jopgood/feanor");

/** Records the App on `repos` (lowercase) under installation `id`. */
export async function addInstallations(access: Access, db: D1Database, id: number, repos: string[]): Promise<void> {
	for (const repo of repos) mustSee(access, repo);
	await Promise.all(repos.map((repo) => db.prepare("INSERT OR IGNORE INTO installations (github_installation_id, repo) VALUES (?, ?)").bind(id, repo).run()));
}

/** Forgets the App on `repos` under installation `id`. */
export async function removeInstallations(access: Access, db: D1Database, id: number, repos: string[]): Promise<void> {
	for (const repo of repos) mustSee(access, repo);
	await Promise.all(repos.map((repo) => db.prepare("DELETE FROM installations WHERE github_installation_id = ? AND repo = ?").bind(id, repo).run()));
}

/** Forgets every repository `access` sees under installation `id` (the App was uninstalled). */
export async function removeInstallation(access: Access, db: D1Database, id: number): Promise<void> {
	const scope = repoWhere(access);
	await db.prepare(`DELETE FROM installations WHERE github_installation_id = ? AND (${scope.sql})`).bind(id, ...scope.params).run();
}
