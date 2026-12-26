// One review of a pull request (specs/review-stage.md): the runner posts it with its findings to the
// relay (`POST /runner/reviews`), and the relay stores them in D1 and serves them back
// (`GET /runner/reviews`). The runner cuts texts down to the limits here before it posts.
import * as z from "zod";

/** The longest a finding's title is. */
export const MAX_TITLE = 500;
/** The longest a finding's detail, and a vote's reason, is. */
export const MAX_DETAIL = 5000;
/** The most findings in one review: its new ones, and the open bugs checked again. */
export const MAX_FINDINGS = 500;
/** The most votes on one finding. */
export const MAX_VOTES = 20;

const text = (max: number) => z.string().min(1).max(max);
const whole = z.number().int().nonnegative();
const positive = z.number().int().positive();
/** A full commit SHA, SHA-1 or SHA-256. */
export const Sha = z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/, "must be a full commit SHA");

export const Verdict = z.enum(["bug", "nit", "pre_existing"]);
export type Verdict = z.infer<typeof Verdict>;
export const Severity = z.enum(["high", "medium", "low"]);
export type Severity = z.infer<typeof Severity>;
/** `fix`: bugs went back to be fixed. `done`: the last review of its task. `failed`: it failed twice, or stopped at its own budget. */
export const ReviewOutcome = z.enum(["fix", "done", "failed"]);
export type ReviewOutcome = z.infer<typeof ReviewOutcome>;

/** One verifier's vote on one finding. */
export const Vote = z.looseObject({
	/** Which verifier, from 1. */
	verifier: positive,
	real: z.boolean(),
	verdict: Verdict,
	severity: Severity,
	reason: z.string().max(MAX_DETAIL),
});
export type Vote = z.infer<typeof Vote>;

export const Finding = z.looseObject({
	/** The order in the review. */
	seq: whole,
	/** The lens that found it: a file name in `lenses/`, which a repository can add to. */
	lens: text(100),
	/** What the votes decided, or the finder's own when it was rejected. */
	verdict: Verdict,
	severity: Severity,
	file: text(1000),
	/** Null when it is about the whole file. */
	line: positive.nullable(),
	title: text(MAX_TITLE),
	detail: z.string().max(MAX_DETAIL),
	/** Whether a quorum of verifiers said it is real. */
	agreed: z.boolean(),
	votes_real: whole,
	votes: z.array(Vote).max(MAX_VOTES),
	/** The finding of an earlier review this one checks again. */
	carried_from: z.looseObject({ review_id: z.uuid(), seq: whole }).nullable(),
});
export type Finding = z.infer<typeof Finding>;

/** The settings a review ran with. */
export const ReviewSettings = z.looseObject({
	model: text(100).nullish(),
	effort: text(100).nullish(),
	lenses: z.array(text(100)).max(100),
	verifiers: positive,
	quorum: positive,
	budget_usd: z.number().nonnegative().nullish(),
});
export type ReviewSettings = z.infer<typeof ReviewSettings>;

export const Review = z.looseObject({
	id: z.uuid(),
	/** The GitHub tracking issue. */
	issue: positive,
	pr: positive,
	run_url: text(500),
	/** 1 is the task's first review. */
	round: positive,
	/** The reviewed diff goes from here to `head_sha`. */
	base_sha: Sha,
	head_sha: Sha,
	/** Whether it covered the whole pull request, not only the changes since the last review. */
	full_diff: z.boolean(),
	outcome: ReviewOutcome,
	/** The blueprint's preset, the review stage's trace, and its settings. Null for a review from before they were sent. */
	preset: text(100).nullish(),
	trace_id: z.uuid().nullish(),
	settings: ReviewSettings.nullish(),
});
export type Review = z.infer<typeof Review>;

/** `POST /runner/reviews`. */
export const ReviewUpload = z.looseObject({
	review: Review,
	findings: z
		.array(Finding)
		.max(MAX_FINDINGS)
		.refine((all) => new Set(all.map((f) => f.seq)).size === all.length, "must each have their own seq"),
});
export type ReviewUpload = z.infer<typeof ReviewUpload>;

/** A stored review with its findings, in order. `created_at` is the relay's clock, epoch ms. */
export const StoredReview = z.looseObject({ ...Review.shape, created_at: whole, findings: z.array(Finding) });
export type StoredReview = z.infer<typeof StoredReview>;

/**
 * `GET /runner/reviews?pr=&issue=`: the last commit of the pull request that a review covered, in any
 * task, or null when none has; and the task's reviews, oldest first.
 */
export const ReviewsResponse = z.looseObject({ last_reviewed_sha: Sha.nullable(), reviews: z.array(StoredReview) });
export type ReviewsResponse = z.infer<typeof ReviewsResponse>;
