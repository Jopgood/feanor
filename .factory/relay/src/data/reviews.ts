// Reviews of pull requests (specs/review-stage.md, Relay): `reviews`, one row per review, and
// `findings`, what each one found. `findings` has no `repo` column, so a finding is always written and
// read through its review. Repositories are stored lowercase.
import type { FindingRef } from "../../../runner/schemas/feedback.ts";
import type { Finding, ReviewUpload, StoredReview } from "../../../runner/schemas/review.ts";
import { all, first } from "../db.ts";
import { FindingRow, HeadRow, RepoRow, ReviewRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import { AccessError, canSee, mustSee, repoWhere } from "./access.ts";
import { jsonChunks } from "./json-rows.ts";
import { addPull } from "./pull-requests.ts";

const FINDING_COLUMNS = ["seq", "lens", "verdict", "severity", "file", "line", "title", "detail", "agreed", "votes_real", "votes", "carried_from"] as const;

/**
 * Stores a review, its findings and its pull request's row for `repo`, all or nothing. False when `repo` already has this
 * review, which is left as it was. A review with this ID in a repository `access` can't see is not found.
 */
export async function saveReview(access: Access, db: D1Database, repo: string, { review: r, findings }: ReviewUpload, now: number): Promise<boolean> {
	mustSee(access, repo);
	const row = db
		.prepare("INSERT INTO reviews (id, repo, issue, pr, run_url, round, base_sha, head_sha, full_diff, outcome, preset, trace_id, settings, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
		.bind(r.id, repo.toLowerCase(), r.issue, r.pr, r.run_url, r.round, r.base_sha, r.head_sha, r.full_diff ? 1 : 0, r.outcome, r.preset ?? null, r.trace_id ?? null, r.settings ? JSON.stringify(r.settings) : null, now);
	const insert = `INSERT INTO findings (review_id, ${FINDING_COLUMNS.join(", ")}) SELECT ?, ${FINDING_COLUMNS.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?)`;
	try {
		// One transaction: a repeated ID fails the first statement, so nothing of it is written.
		await db.batch([row, addPull(access, db, repo, r.pr, r.issue), ...jsonChunks(findings).map((json) => db.prepare(insert).bind(r.id, json))]);
		return true;
	} catch (e) {
		const owner = await first(RepoRow, db.prepare("SELECT repo FROM reviews WHERE id = ?").bind(r.id), "review owner");
		if (!owner) throw e;
		if (!canSee(access, owner.repo)) throw new AccessError();
		return false;
	}
}

/** The last commit of a pull request that a review covered, in any task; a failed review covers nothing. */
export async function lastReviewedSha(access: Access, db: D1Database, repo: string, pr: number): Promise<string | null> {
	const scope = repoWhere(access);
	const row = await first(
		HeadRow,
		db.prepare(`SELECT head_sha FROM reviews WHERE repo = ? AND pr = ? AND outcome <> 'failed' AND (${scope.sql}) ORDER BY created_at DESC, rowid DESC LIMIT 1`).bind(repo.toLowerCase(), pr, ...scope.params),
		"last reviewed commit",
	);
	return row?.head_sha ?? null;
}

/** A task's reviews with their findings, oldest first. */
export async function taskReviews(access: Access, db: D1Database, repo: string, issue: number): Promise<StoredReview[]> {
	const scope = repoWhere(access, "r.repo");
	const where = `r.repo = ? AND r.issue = ? AND (${scope.sql})`;
	const params = [repo.toLowerCase(), issue, ...scope.params];
	const reviews = await all(ReviewRow, db.prepare(`SELECT r.* FROM reviews r WHERE ${where} ORDER BY r.created_at, r.rowid`).bind(...params), "reviews");
	if (!reviews.length) return [];
	const rows = await all(FindingRow, db.prepare(`SELECT f.* FROM findings f JOIN reviews r ON r.id = f.review_id WHERE ${where} ORDER BY f.review_id, f.seq`).bind(...params), "findings");
	const byReview = new Map<string, Finding[]>(reviews.map((r) => [r.id, []]));
	for (const { review_id, ...f } of rows) byReview.get(review_id)?.push(f);
	return reviews.map(({ repo: _, ...r }) => ({ ...r, findings: byReview.get(r.id) ?? [] }));
}

/** Every finding of a pull request's reviews, in any task, oldest first. */
export async function pullFindings(access: Access, db: D1Database, repo: string, pr: number): Promise<FindingRow[]> {
	const scope = repoWhere(access, "r.repo");
	return all(
		FindingRow,
		db
			.prepare(`SELECT f.* FROM findings f JOIN reviews r ON r.id = f.review_id WHERE r.repo = ? AND r.pr = ? AND (${scope.sql}) ORDER BY r.created_at, r.rowid, f.seq`)
			.bind(repo.toLowerCase(), pr, ...scope.params),
		"pull request findings",
	);
}

/**
 * Finds a finding as it was first reported, among one pull request's `findings`: `carried_from` is
 * followed back as far as it leads to one of them. Null for a finding that isn't one of them.
 */
export function firstReported(findings: readonly FindingRow[]): (ref: FindingRef) => FindingRow | null {
	const key = (ref: FindingRef) => `${ref.review_id}/${ref.seq}`;
	const byKey = new Map(findings.map((f) => [key(f), f]));
	return (ref) => {
		const seen = new Set<FindingRow>();
		let found = byKey.get(key(ref)) ?? null;
		while (found?.carried_from) {
			seen.add(found);
			const earlier = byKey.get(key(found.carried_from));
			if (!earlier || seen.has(earlier)) break;
			found = earlier;
		}
		return found;
	};
}
