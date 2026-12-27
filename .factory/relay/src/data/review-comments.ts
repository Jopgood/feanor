// People's comments on Feanor's pull requests (specs/review-measures.md, behaviors 10 and 11):
// `review_comments`, each recorded once, with what a run did about it. Repositories are stored lowercase.
import type { CommentRef, FeedbackUpload, ReviewComment } from "../../../runner/schemas/feedback.ts";
import { all } from "../db.ts";
import { AnsweredCommentRow, CommentKeyRow, CommentRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import { AccessError, mustSee, repoWhere } from "./access.ts";
import { jsonChunks } from "./json-rows.ts";
import { firstReported, pullFindings } from "./reviews.ts";

const COLUMNS = ["kind", "github_id", "author", "path", "line", "body", "url", "review_id", "seq", "created_at"] as const;
const key = (c: { kind: string; github_id: number }) => `${c.kind}/${c.github_id}`;

/**
 * Stores a pull request's new comments and the answers, all or nothing. A comment or an answer that is
 * already stored stays as it was. An answer to a comment this pull request doesn't have is not found.
 */
export async function saveFeedback(access: Access, db: D1Database, repo: string, { pr, issue, comments, answers }: FeedbackUpload): Promise<void> {
	mustSee(access, repo);
	const name = repo.toLowerCase();
	if (answers.length) {
		const known = new Set([...(await storedKeys(access, db, name, pr, answers)), ...comments.map(key)]);
		if (!answers.every((a) => known.has(key(a)))) throw new AccessError();
	}
	const first = comments.some((c) => c.finding) ? firstReported(await pullFindings(access, db, name, pr)) : () => null;
	const rows = comments.map(({ finding, ...c }) => {
		// The marker it comes from is on GitHub, so it can name a finding that was never stored here.
		const found = finding && first(finding);
		return { ...c, review_id: found?.review_id ?? null, seq: found?.seq ?? null };
	});
	const insert = `INSERT INTO review_comments (repo, pr, issue, ${COLUMNS.join(", ")})
		SELECT ?1, ?2, coalesce(?3, (SELECT issue FROM pull_requests WHERE repo = ?1 AND pr = ?2)), ${COLUMNS.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?4)
		WHERE true ON CONFLICT DO NOTHING`;
	const answer = "UPDATE review_comments SET result = ?, note = ?, commit_sha = ?, trace_id = ? WHERE repo = ? AND kind = ? AND github_id = ? AND pr = ? AND result IS NULL";
	const statements = [
		...jsonChunks(rows).map((json) => db.prepare(insert).bind(name, pr, issue ?? null, json)),
		...answers.map((a) => db.prepare(answer).bind(a.result, a.note ?? null, a.commit_sha ?? null, a.trace_id ?? null, name, a.kind, a.github_id, pr)),
	];
	if (statements.length) await db.batch(statements);
}

/** The keys of those of `refs` that are stored for the pull request. */
async function storedKeys(access: Access, db: D1Database, repo: string, pr: number, refs: readonly CommentRef[]): Promise<string[]> {
	const scope = repoWhere(access);
	const rows = await all(
		CommentKeyRow,
		db
			.prepare(`SELECT kind, github_id FROM review_comments WHERE repo = ? AND pr = ? AND github_id IN (SELECT value FROM json_each(?)) AND (${scope.sql})`)
			.bind(repo, pr, JSON.stringify(refs.map((r) => r.github_id)), ...scope.params),
		"review comment keys",
	);
	return rows.map(key);
}

/** A pull request's comments that no run has answered, oldest first. */
export async function unansweredComments(access: Access, db: D1Database, repo: string, pr: number): Promise<ReviewComment[]> {
	const scope = repoWhere(access);
	const rows = await all(
		CommentRow,
		db
			.prepare(`SELECT ${COLUMNS.join(", ")} FROM review_comments WHERE repo = ? AND pr = ? AND result IS NULL AND (${scope.sql}) ORDER BY created_at, github_id`)
			.bind(repo.toLowerCase(), pr, ...scope.params),
		"review comments",
	);
	return rows.map(({ review_id, seq, ...c }) => ({ ...c, finding: review_id !== null && seq !== null ? { review_id, seq } : null }));
}

/** A task's comments with what a run did about each, oldest first. */
export function taskComments(access: Access, db: D1Database, repo: string, issue: number): Promise<AnsweredCommentRow[]> {
	const scope = repoWhere(access);
	return all(
		AnsweredCommentRow,
		db.prepare(`SELECT * FROM review_comments WHERE repo = ? AND issue = ? AND (${scope.sql}) ORDER BY created_at, github_id`).bind(repo.toLowerCase(), issue, ...scope.params),
		"a task's review comments",
	);
}
