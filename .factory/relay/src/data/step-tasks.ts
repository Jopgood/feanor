// The `step_tasks` table: a spec's delivery steps as tasks of their own, by their repository
// (lowercase) and the parent task's tracking issue. A row is written once the step has its tracking
// issue. The step's own origin is in `task_origins`, like any task's (origins.ts).
import { all, first } from "../db.ts";
import { StepTaskRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import { mustSee, repoWhere } from "./access.ts";

/** Of the step's own origin: the first one of its tracking issue, as `originOf` reads it. */
const own = (column: string) => `(SELECT ${column} FROM task_origins o WHERE o.repo = step_tasks.repo AND o.issue = step_tasks.issue ORDER BY o.rowid LIMIT 1)`;
const COLUMNS = `parent_issue, step, issue, title, external_ref, spec, started_at, ${own("integration")} AS origin, ${own("url")} AS origin_url`;

/** The steps under a task, in order: every spec's it had. */
export function stepTasks(access: Access, db: D1Database, repo: string, parent: number): Promise<StepTaskRow[]> {
	const scope = repoWhere(access);
	return all(StepTaskRow, db.prepare(`SELECT ${COLUMNS} FROM step_tasks WHERE repo = ? AND parent_issue = ? AND (${scope.sql}) ORDER BY step`).bind(repo.toLowerCase(), parent, ...scope.params), "step tasks");
}

/** Every step task in `repo`. */
export function repoStepTasks(access: Access, db: D1Database, repo: string): Promise<StepTaskRow[]> {
	const scope = repoWhere(access);
	return all(StepTaskRow, db.prepare(`SELECT ${COLUMNS} FROM step_tasks WHERE repo = ? AND (${scope.sql})`).bind(repo.toLowerCase(), ...scope.params), "step tasks");
}

/** The step whose own tracking issue is `issue`, or null. */
export function stepTaskOf(access: Access, db: D1Database, repo: string, issue: number): Promise<StepTaskRow | null> {
	const scope = repoWhere(access);
	return first(StepTaskRow, db.prepare(`SELECT ${COLUMNS} FROM step_tasks WHERE repo = ? AND issue = ? AND (${scope.sql})`).bind(repo.toLowerCase(), issue, ...scope.params), "step tasks");
}

/** Records a new step. */
export async function addStepTask(access: Access, db: D1Database, repo: string, s: Pick<StepTaskRow, "parent_issue" | "step" | "issue" | "title" | "spec">): Promise<void> {
	mustSee(access, repo);
	await db.prepare("INSERT INTO step_tasks (repo, parent_issue, step, issue, title, spec) VALUES (?, ?, ?, ?, ?, ?)").bind(repo.toLowerCase(), s.parent_issue, s.step, s.issue, s.title, s.spec).run();
}

/** Records a step's mirror in the parent's origin. */
export async function setStepMirror(access: Access, db: D1Database, repo: string, issue: number, ref: string): Promise<void> {
	mustSee(access, repo);
	await db.prepare("UPDATE step_tasks SET external_ref = ? WHERE repo = ? AND issue = ?").bind(ref, repo.toLowerCase(), issue).run();
}

/** Marks the step `issue` started; false when it already was, or when `issue` is no step. Of two starts at once, one gets true. */
export async function markStepStarted(access: Access, db: D1Database, repo: string, issue: number, at: number): Promise<boolean> {
	mustSee(access, repo);
	const r = await db.prepare("UPDATE step_tasks SET started_at = ? WHERE repo = ? AND issue = ? AND started_at IS NULL").bind(at, repo.toLowerCase(), issue).run();
	return r.meta.changes > 0;
}

/** Takes back a start whose run couldn't be dispatched. */
export async function unmarkStepStarted(access: Access, db: D1Database, repo: string, issue: number): Promise<void> {
	mustSee(access, repo);
	await db.prepare("UPDATE step_tasks SET started_at = NULL WHERE repo = ? AND issue = ?").bind(repo.toLowerCase(), issue).run();
}
