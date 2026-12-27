// Reviews in the console (specs/review-measures.md, behaviors 6, 8, 14–20), from the relay's own storage.
//
//   GET /api/repos/:owner/:repo/reviews?days=                    each preset's measures (measures.ts); all time without `days`
//   GET /api/repos/:owner/:repo/tasks/:issue/reviews             the task's findings, their outcomes, and the comments
//   POST /api/repos/:owner/:repo/findings/:review/:seq/outcome   an OutcomeBody: the outcome the signed-in person picked
//
// api.ts authenticates the caller and passes its access: only people who can push to the repository
// get here, and each of them may set any outcome.
import type { FindingRef } from "../../runner/schemas/feedback.ts";
import { AccessError } from "./data/access.ts";
import { currentOutcome, mergedOutcomes, pullOutcomes, saveConsoleOutcome } from "./data/outcomes.ts";
import { countPulls, mergedPulls, taskPulls } from "./data/pull-requests.ts";
import { taskComments } from "./data/review-comments.ts";
import { firstReported, mergedFindings, mergedReviews, pullFindings, pullReviews, reviewedPull } from "./data/reviews.ts";
import { storedTraces } from "./data/traces.ts";
import { StatusError } from "./errors.ts";
import { measures } from "./measures.ts";
import { positive } from "./reviews.ts";
import type { OutcomeBody } from "./schemas/api.ts";
import type { OutcomeRow } from "./schemas/d1.ts";
import { stepTrace } from "./traces.ts";
import type { Access, UserAccess } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { Env } from "./types/env.ts";
import type { FindingView, OutcomeView, ReviewMeasures, TaskReviews } from "./types/reviews.ts";

const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The answer to a GET of `parts` in `repo`, or null for a path that isn't one of these. */
export async function readReviews(env: Env, access: Access, repo: string, parts: string[], params: URLSearchParams, now: number = Date.now()): Promise<ReviewMeasures | TaskReviews | null> {
	const [route, issue, sub] = parts;
	if (route === "reviews" && parts.length === 1) {
		const days = params.has("days") ? positive(params, "days") : null;
		if (params.has("days") && days === null) throw new StatusError(400, "days must be a positive whole number.");
		return measured(env, access, repo, days, now);
	}
	if (route === "tasks" && sub === "reviews" && parts.length === 3) {
		if (!/^[1-9]\d{0,14}$/.test(issue ?? "")) throw new StatusError(400, "Bad issue number.");
		return taskReviews(env, access, repo, Number(issue), now);
	}
	return null;
}

async function measured(env: Env, access: Access, repo: string, days: number | null, now: number): Promise<ReviewMeasures> {
	const since = days === null ? 0 : now - days * DAY_MS;
	const [reviewed, pulls, reviews, findings, outcomes] = await Promise.all([
		countPulls(access, env.DB, repo),
		mergedPulls(access, env.DB, repo, since),
		mergedReviews(access, env.DB, repo, since),
		mergedFindings(access, env.DB, repo, since),
		mergedOutcomes(access, env.DB, repo, since),
	]);
	return { days, reviewed, presets: measures({ pulls, reviews, findings, outcomes }) };
}

const same = (a: FindingRef, b: FindingRef): boolean => a.review_id === b.review_id && a.seq === b.seq;

async function taskReviews(env: Env, access: Access, repo: string, issue: number, now: number): Promise<TaskReviews> {
	const [pulls, comments] = await Promise.all([taskPulls(access, env.DB, repo, issue), taskComments(access, env.DB, repo, issue)]);
	const found = await Promise.all(
		pulls.map(async ({ pr }) => {
			const [reviews, findings, outcomes] = await Promise.all([pullReviews(access, env.DB, repo, pr), pullFindings(access, env.DB, repo, pr), pullOutcomes(access, env.DB, repo, pr)]);
			return { reviews: new Map(reviews.map((r) => [r.id, r])), findings, outcomes };
		}),
	);
	const ids = [...found.flatMap((p) => [...[...p.reviews.values()].map((r) => r.trace_id), ...p.outcomes.map((o) => o.trace_id)]), ...comments.map((c) => c.trace_id)];
	const trace = stepTrace(env, await storedTraces(access, env.DB, repo, [...new Set(ids.filter((id) => typeof id === "string"))]), now);

	const outcomeView = ({ outcome, source, set_by, note, commit_sha, trace_id, created_at, comment_kind, comment_id }: OutcomeRow): OutcomeView => ({
		outcome, source, set_by, note, commit_sha, created_at,
		trace: trace(trace_id, created_at),
		comment: comment_kind !== null && comment_id !== null ? { kind: comment_kind, github_id: comment_id } : null,
	});
	const views = found.flatMap(({ reviews, findings, outcomes }) => {
		const first = firstReported(findings);
		// Those a review of this task reported or checked again; another task's are on its own page.
		const mine = new Set(findings.filter((f) => reviews.get(f.review_id)?.issue === issue).map(first));
		return findings.flatMap((f): FindingView[] => {
			const review = reviews.get(f.review_id);
			if (!review || !f.agreed || !mine.has(f)) return [];
			const history = outcomes.filter((o) => same(o, f)).map(outcomeView);
			const outcome = currentOutcome(history);
			const { review_id, seq, lens, verdict, severity, file, line, title, detail } = f;
			return [{
				review_id, seq, lens, verdict, severity, file, line, title, detail,
				pr: review.pr, round: review.round, head_sha: review.head_sha, created_at: review.created_at,
				trace: trace(review.trace_id ?? null, review.created_at),
				outcome, others: history.filter((o) => o !== outcome),
			}];
		});
	});
	return {
		pulls: pulls.map(({ pr, state, merged_at, reverted_at }) => ({ pr, state, merged_at, reverted_at })),
		findings: views,
		comments: comments.map(({ kind, github_id, pr, author, path, line, body, url, created_at, review_id, seq, result, note, commit_sha, trace_id }) => ({
			kind, github_id, pr, author, path, line, body, url, created_at,
			finding: review_id !== null && seq !== null ? { review_id, seq } : null,
			answer: result && { result, note, commit_sha, trace: trace(trace_id, created_at) },
		})),
	};
}

/** Stores the outcome a signed-in person picked. `scope` gets the review's task, for the action's activity row. */
export async function setOutcome(env: Env, access: UserAccess, scope: LogScope, repo: string, review: string, seq: string, { outcome, note }: OutcomeBody, now: number = Date.now()): Promise<void> {
	if (!UUID.test(review) || !/^\d{1,9}$/.test(seq)) throw new AccessError();
	const ref: FindingRef = { review_id: review.toLowerCase(), seq: Number(seq) };
	const found = await reviewedPull(access, env.DB, repo, ref.review_id);
	if (!found) throw new AccessError();
	scope.ids = { ...scope.ids, issue: found.issue };
	await saveConsoleOutcome(access, env.DB, repo, found.pr, ref, { outcome, note: note?.trim() || null, by: access.login }, now);
}
