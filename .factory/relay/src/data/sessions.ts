// The `sessions` table: a Linear issue's task, by its repository (lowercase) and tracking issue,
// and its agent session.
import { first } from "../db.ts";
import { AgentSessionRow, AnyRow, SessionRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import { mustSee, repoWhere } from "./access.ts";

/** A Linear issue's task: its repository and tracking issue, or null. */
export function sessionOfIssue(access: Access, db: D1Database, linearIssueId: string): Promise<SessionRow | null> {
	const scope = repoWhere(access);
	return first(SessionRow, db.prepare(`SELECT repo, tracking_issue FROM sessions WHERE linear_issue_id = ? AND (${scope.sql})`).bind(linearIssueId, ...scope.params), "sessions");
}

/** The Linear issue and agent session of `repo`'s tracking issue, or null. */
export function agentSessionOf(access: Access, db: D1Database, repo: string, trackingIssue: number): Promise<AgentSessionRow | null> {
	const scope = repoWhere(access);
	return first(
		AgentSessionRow,
		db.prepare(`SELECT linear_issue_id, agent_session_id FROM sessions WHERE repo = ? AND tracking_issue = ? AND (${scope.sql})`).bind(repo.toLowerCase(), trackingIssue, ...scope.params),
		"sessions",
	);
}

/** Whether `repo`'s tracking issue has a Linear session. */
export async function hasSession(access: Access, db: D1Database, repo: string, trackingIssue: number): Promise<boolean> {
	return (await agentSessionOf(access, db, repo, trackingIssue)) !== null;
}

/** Whether any of `linearIssueIds` is a task issue of `repo`. */
export async function ownsLinearIssue(access: Access, db: D1Database, repo: string, linearIssueIds: string[]): Promise<boolean> {
	const scope = repoWhere(access);
	const row = await first(
		AnyRow,
		db.prepare(`SELECT 1 FROM sessions WHERE repo = ? AND linear_issue_id IN (SELECT value FROM json_each(?)) AND (${scope.sql}) LIMIT 1`).bind(
			repo.toLowerCase(),
			JSON.stringify(linearIssueIds),
			...scope.params,
		),
		"sessions",
	);
	return row !== null;
}

/** Records a Linear issue's task. Repository names are stored lowercase, as the runner routes look them up. */
export async function saveSession(access: Access, db: D1Database, s: { linearIssueId: string; repo: string; trackingIssue: number; agentSessionId: string }): Promise<void> {
	mustSee(access, s.repo);
	await db
		.prepare(
			`INSERT INTO sessions (linear_issue_id, repo, tracking_issue, agent_session_id) VALUES (?1,?2,?3,?4)
			 ON CONFLICT(linear_issue_id) DO UPDATE SET tracking_issue = ?3, agent_session_id = ?4`,
		)
		.bind(s.linearIssueId, s.repo.toLowerCase(), s.trackingIssue, s.agentSessionId)
		.run();
}
