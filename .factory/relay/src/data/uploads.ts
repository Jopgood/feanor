// The `uploads` table: images added to a task written in the console (uploads.ts). The images
// themselves are in R2; a row is written before its object and deleted after it.
import { all, first } from "../db.ts";
import { UploadRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import { mustSee, repoWhere } from "./access.ts";

/** Records an image of `repo` before its object is written. */
export async function addUpload(access: Access, db: D1Database, u: UploadRow): Promise<void> {
	mustSee(access, u.repo);
	await db
		.prepare("INSERT INTO uploads (id, repo, issue, type, bytes, created_by, created_at) VALUES (?,?,?,?,?,?,?)")
		.bind(u.id, u.repo.toLowerCase(), u.issue, u.type, u.bytes, u.created_by, u.created_at)
		.run();
}

/** An image of `repo`, or null. */
export function findUpload(access: Access, db: D1Database, repo: string, id: string): Promise<UploadRow | null> {
	const scope = repoWhere(access);
	return first(UploadRow, db.prepare(`SELECT * FROM uploads WHERE id = ? AND repo = ? AND (${scope.sql})`).bind(id, repo.toLowerCase(), ...scope.params), "uploads");
}

/** Ties images of `repo` to the task that uses them, so they are kept. One another task has stays with it. */
export async function claimUploads(access: Access, db: D1Database, repo: string, issue: number, ids: string[]): Promise<void> {
	mustSee(access, repo);
	if (ids.length)
		await db
			.prepare("UPDATE uploads SET issue = ? WHERE repo = ? AND issue IS NULL AND id IN (SELECT value FROM json_each(?))")
			.bind(issue, repo.toLowerCase(), JSON.stringify(ids))
			.run();
}

/** Images no task used that are older than `unused`, and any older than `before` (none when null), oldest first. */
export function expiredUploads(access: Access, db: D1Database, unused: number, before: number | null, limit: number): Promise<UploadRow[]> {
	const scope = repoWhere(access);
	return all(
		UploadRow,
		db.prepare(`SELECT * FROM uploads WHERE ((issue IS NULL AND created_at < ?) OR created_at < ?) AND (${scope.sql}) ORDER BY created_at LIMIT ?`).bind(unused, before ?? 0, ...scope.params, limit),
		"expired uploads",
	);
}

/** Deletes images' rows, after their objects. */
export async function deleteUploads(access: Access, db: D1Database, ids: string[]): Promise<void> {
	const scope = repoWhere(access);
	if (ids.length) await db.prepare(`DELETE FROM uploads WHERE id IN (SELECT value FROM json_each(?)) AND (${scope.sql})`).bind(JSON.stringify(ids), ...scope.params).run();
}
