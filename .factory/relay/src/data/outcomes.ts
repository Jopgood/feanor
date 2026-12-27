// What happened to each finding (specs/review-measures.md, behaviors 4–7): `finding_outcomes`, which
// is only added to. It has no `repo` column, so an outcome is always written and read through its
// finding's review. An outcome belongs to the finding as first reported, whichever round it names.
import type { FindingRef, NewOutcome, Outcome, OutcomeSource, OutcomesUpload } from "../../../runner/schemas/feedback.ts";
import { all } from "../db.ts";
import { StatusError } from "../errors.ts";
import { MeasuredOutcome, OutcomeRow } from "../schemas/d1.ts";
import type { Access } from "../types/access.ts";
import { AccessError, mustSee, repoWhere } from "./access.ts";
import { MERGED_SINCE } from "./pull-requests.ts";
import { firstReported, pullFindings } from "./reviews.ts";

/**
 * The insert adds nothing for an outcome that is already there. With a comment, that is one of the
 * same finding and comment (the unique index). Without one, a finding may go fixed, open, fixed
 * again, so it is one with the same source and outcome that has the same trace, or the same commit
 * from an implement run, or is the factory's latest and names the same commit.
 */
const INSERT = `INSERT INTO finding_outcomes (review_id, seq, outcome, source, set_by, note, commit_sha, comment_kind, comment_id, trace_id, created_at)
	SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11
	WHERE ?9 IS NOT NULL OR NOT EXISTS (
		SELECT 1 FROM finding_outcomes o WHERE o.review_id = ?1 AND o.seq = ?2 AND o.outcome = ?3 AND o.source = ?4 AND (
			o.trace_id = ?10
			OR (?4 = 'implement' AND o.commit_sha = ?7)
			OR (o.commit_sha IS ?7 AND o.id = (SELECT max(id) FROM finding_outcomes WHERE review_id = ?1 AND seq = ?2 AND source IN ('review', 'implement')))
		)
	)
	ON CONFLICT DO NOTHING`;

/**
 * Stores outcomes of `repo`'s pull request, all or nothing; repeated ones add nothing. A finding that
 * isn't one of that pull request's is not found, and a rejected one can't have an outcome.
 */
export async function saveOutcomes(access: Access, db: D1Database, repo: string, { pr, outcomes }: OutcomesUpload, now: number): Promise<void> {
	mustSee(access, repo);
	if (!outcomes.length) return;
	const target = await targets(access, db, repo, pr);
	const insert = (o: NewOutcome): D1PreparedStatement => {
		const finding = target(o.finding);
		const [by, comment, commit] = o.source === "reply" ? [o.set_by, o.comment, null] : [null, null, o.commit_sha ?? null];
		return db.prepare(INSERT).bind(finding.review_id, finding.seq, o.outcome, o.source, by, o.note ?? null, commit, comment?.kind ?? null, comment?.github_id ?? null, o.trace_id ?? null, now);
	};
	await db.batch(outcomes.map(insert));
}

/** Finds the finding of `pr` that an outcome belongs to, or throws when there is none or it can't have one. */
async function targets(access: Access, db: D1Database, repo: string, pr: number): Promise<(ref: FindingRef) => FindingRef> {
	const first = firstReported(await pullFindings(access, db, repo, pr));
	return (ref) => {
		const finding = first(ref);
		if (!finding) throw new AccessError();
		if (!finding.agreed) throw new StatusError(400, `finding ${finding.review_id}/${finding.seq} was rejected, so it has no outcome`);
		return finding;
	};
}

/** Stores the outcome `by` (a GitHub login) picked in the console for a finding of `repo`'s pull request. Each pick is kept. */
export async function saveConsoleOutcome(access: Access, db: D1Database, repo: string, pr: number, ref: FindingRef, { outcome, note, by }: { outcome: Outcome; note: string | null; by: string }, now: number): Promise<void> {
	mustSee(access, repo);
	const finding = (await targets(access, db, repo, pr))(ref);
	await db.prepare("INSERT INTO finding_outcomes (review_id, seq, outcome, source, set_by, note, created_at) VALUES (?, ?, ?, 'console', ?, ?, ?)").bind(finding.review_id, finding.seq, outcome, by, note, now).run();
}

/** The outcomes set for findings of `repo`'s pull requests merged since `since`, in the order they were set. */
export function mergedOutcomes(access: Access, db: D1Database, repo: string, since: number): Promise<MeasuredOutcome[]> {
	const scope = repoWhere(access, "r.repo");
	return all(
		MeasuredOutcome,
		db
			.prepare(`SELECT o.review_id, o.seq, o.outcome, o.source FROM finding_outcomes o JOIN reviews r ON r.id = o.review_id ${MERGED_SINCE} WHERE r.repo = ? AND (${scope.sql}) ORDER BY o.id`)
			.bind(since, repo.toLowerCase(), ...scope.params),
		"outcomes of merged pull requests",
	);
}

/** Every outcome set for a pull request's findings, in the order they were set. */
export function pullOutcomes(access: Access, db: D1Database, repo: string, pr: number): Promise<OutcomeRow[]> {
	const scope = repoWhere(access, "r.repo");
	return all(
		OutcomeRow,
		db.prepare(`SELECT o.* FROM finding_outcomes o JOIN reviews r ON r.id = o.review_id WHERE r.repo = ? AND r.pr = ? AND (${scope.sql}) ORDER BY o.id`).bind(repo.toLowerCase(), pr, ...scope.params),
		"finding outcomes",
	);
}

const byPerson = (source: OutcomeSource): boolean => source === "reply" || source === "console";

/** The outcome that counts, of one finding's `history` in order: a person's latest, else the factory's latest. */
export const currentOutcome = <T extends { source: OutcomeSource }>(history: readonly T[]): T | null =>
	history.findLast((o) => byPerson(o.source)) ?? history.at(-1) ?? null;
