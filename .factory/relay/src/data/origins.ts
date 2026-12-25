// The `task_origins` table: where each task was asked from, by its repository (lowercase) and tracking
// issue: the integration, the item's own ID there and its conversation. A task from a GitHub issue has
// no row: its tracking issue is its origin. `sessions`, which this replaced, is still written for one
// release (old-tables.ts).
import { all, first } from "../db.ts";
import { AnyRow, IssueRow, OriginRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import type { Origin } from "../types/integration.ts";
import { mustSee, repoWhere } from "./access.ts";
import * as old from "./old-tables.ts";

const origin = (r: OriginRow): Origin & { ref: string } => ({ integration: r.integration, repo: r.repo, issue: r.issue, ref: r.external_ref, session: r.external_session, thread: r.thread, account: r.account, url: r.url });

/** The integration of a task from a GitHub issue. */
export const GITHUB = "github";
/** Such a task's origin: its tracking issue. */
export const githubOrigin = (repo: string, issue: number): Origin => ({ integration: GITHUB, repo, issue, ref: String(issue), session: null, thread: null });

/** The task an integration's item started, or null. */
export async function originOfRef(access: Access, db: D1Database, integration: string, ref: string): Promise<Origin | null> {
	const scope = repoWhere(access);
	const row = await first(OriginRow, db.prepare(`SELECT * FROM task_origins WHERE integration = ? AND external_ref = ? AND (${scope.sql})`).bind(integration, ref, ...scope.params), "task origins");
	return row && origin(row);
}

/** The origin of `repo`'s tracking issue, or null. */
export async function originOf(access: Access, db: D1Database, repo: string, issue: number): Promise<Origin | null> {
	const scope = repoWhere(access);
	const row = await first(
		OriginRow,
		// Two items can share a tracking issue; the first to use it is the task's origin.
		db.prepare(`SELECT * FROM task_origins WHERE repo = ? AND issue = ? AND (${scope.sql}) ORDER BY rowid LIMIT 1`).bind(repo.toLowerCase(), issue, ...scope.params),
		"task origins",
	);
	return row && origin(row);
}

/** The tracking issues in `repo` of the tasks asked in `integration`. */
export async function issuesFrom(access: Access, db: D1Database, integration: string, repo: string): Promise<number[]> {
	const scope = repoWhere(access);
	const rows = await all(
		IssueRow,
		db.prepare(`SELECT issue FROM task_origins WHERE integration = ? AND repo = ? AND issue IS NOT NULL AND (${scope.sql})`).bind(integration, repo.toLowerCase(), ...scope.params),
		"task origins",
	);
	return rows.map((r) => r.issue);
}

/** Whether any of an integration's items `refs` started a task in `repo`. */
export async function ownsRef(access: Access, db: D1Database, integration: string, repo: string, refs: string[]): Promise<boolean> {
	const scope = repoWhere(access);
	const row = await first(
		AnyRow,
		db
			.prepare(`SELECT 1 FROM task_origins WHERE integration = ? AND repo = ? AND external_ref IN (SELECT value FROM json_each(?)) AND (${scope.sql}) LIMIT 1`)
			.bind(integration, repo.toLowerCase(), JSON.stringify(refs), ...scope.params),
		"task origins",
	);
	return row !== null;
}

/** Records a task's origin. An item keeps the repository it started in; names are stored lowercase, as the runner routes look them up. */
export async function saveOrigin(access: Access, db: D1Database, o: Origin & { ref: string }): Promise<void> {
	mustSee(access, o.repo);
	await db.batch([
		db
			.prepare(
				`INSERT INTO task_origins (integration, external_ref, repo, issue, external_session, thread, account, url) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
				 ON CONFLICT(integration, external_ref) DO UPDATE SET issue = ?4, external_session = ?5, thread = COALESCE(?6, thread), account = COALESCE(?7, account), url = COALESCE(?8, url)`,
			)
			.bind(o.integration, o.ref, o.repo.toLowerCase(), o.issue, o.session, o.thread, o.account ?? null, o.url ?? null),
		...old.putSession(db, o),
	]);
}
