// What happened to a review's findings, and what people said about them (specs/review-measures.md,
// behaviors 4–11): the runner posts outcomes (`POST /runner/outcomes`), and comments with their
// answers (`POST /runner/feedback`), and reads both back (`GET /runner/feedback`). The runner redacts
// every text before it posts.
import * as z from "zod";
import { Finding, MAX_DETAIL, Sha } from "./review.ts";

/** The longest a comment is: GitHub's own limit. */
export const MAX_COMMENT = 65_536;
/** The most outcomes, comments or answers in one request. */
export const MAX_FEEDBACK = 200;

const whole = z.number().int().nonnegative();
const positive = z.number().int().positive();
const login = z.string().min(1).max(100);
const note = z.string().max(MAX_DETAIL).nullish();

export const Outcome = z.enum(["fixed", "wrong", "unimportant", "open"]);
export type Outcome = z.infer<typeof Outcome>;

/** Who or what set an outcome: the factory (`review`, `implement`) or a person (`reply`, `console`). */
export const OutcomeSource = z.enum(["review", "implement", "reply", "console"]);
export type OutcomeSource = z.infer<typeof OutcomeSource>;

/** A finding. The relay follows `carried_from` to the one first reported, so any round's will do. */
export const FindingRef = z.looseObject({ review_id: z.uuid(), seq: whole });
export type FindingRef = z.infer<typeof FindingRef>;

/** A review's summary or a line comment, by GitHub's ID. */
export const CommentRef = z.looseObject({ kind: z.enum(["review", "line"]), github_id: positive });
export type CommentRef = z.infer<typeof CommentRef>;

const common = { finding: FindingRef, note, trace_id: z.uuid().nullish() };

/** One outcome a run sets. `console` isn't one: only a signed-in person sets those. */
export const NewOutcome = z.discriminatedUnion("source", [
	/** A later review checked the bug again. */
	z.looseObject({ ...common, source: z.literal("review"), outcome: z.enum(["fixed", "wrong", "open"]), commit_sha: Sha.nullish() }),
	/** The implement run named the commit that fixed it. */
	z.looseObject({ ...common, source: z.literal("implement"), outcome: z.literal("fixed"), commit_sha: Sha }),
	/** A person said so in a comment; `set_by` is their login. */
	z.looseObject({ ...common, source: z.literal("reply"), outcome: z.enum(["wrong", "unimportant"]), comment: CommentRef, set_by: login }),
]);
export type NewOutcome = z.infer<typeof NewOutcome>;

/** `POST /runner/outcomes`: outcomes of one pull request's findings, in the order they were set. */
export const OutcomesUpload = z.looseObject({ pr: positive, outcomes: z.array(NewOutcome).max(MAX_FEEDBACK) });
export type OutcomesUpload = z.infer<typeof OutcomesUpload>;

/** A comment or a review summary, as it was written on GitHub. */
export const ReviewComment = z.looseObject({
	...CommentRef.shape,
	author: login,
	/** Null for a summary. */
	path: z.string().min(1).max(1000).nullable(),
	line: positive.nullable(),
	body: z.string().min(1).max(MAX_COMMENT),
	url: z.string().min(1).max(500),
	/** The finding it replies to. One the relay doesn't have for this pull request is stored as null. */
	finding: FindingRef.nullable(),
	/** GitHub's time, epoch ms. */
	created_at: whole,
});
export type ReviewComment = z.infer<typeof ReviewComment>;

/** What a run did about a comment. */
export const CommentAnswer = z.looseObject({
	...CommentRef.shape,
	result: z.enum(["changed", "unchanged"]),
	/** What changed, or why nothing did. */
	note,
	commit_sha: Sha.nullish(),
	trace_id: z.uuid().nullish(),
});
export type CommentAnswer = z.infer<typeof CommentAnswer>;

/** `POST /runner/feedback`: one pull request's comments, and answers to these or to ones stored before. */
export const FeedbackUpload = z.looseObject({
	pr: positive,
	/** The task's tracking issue. Left out, it is the pull request's own task, when the relay knows it. */
	issue: positive.nullish(),
	comments: z.array(ReviewComment).max(MAX_FEEDBACK).default([]),
	answers: z.array(CommentAnswer).max(MAX_FEEDBACK).default([]),
});
export type FeedbackUpload = z.infer<typeof FeedbackUpload>;

/** A stored outcome. `created_at` is the relay's clock, epoch ms. */
export const StoredOutcome = z.looseObject({
	outcome: Outcome,
	source: OutcomeSource,
	set_by: z.string().nullable(),
	note: z.string().nullable(),
	commit_sha: z.string().nullable(),
	trace_id: z.string().nullable(),
	created_at: whole,
});
export type StoredOutcome = z.infer<typeof StoredOutcome>;

/**
 * `GET /runner/feedback?pr=`: the pull request's confirmed findings, each once, as first reported,
 * with its current outcome; and the comments no run has answered. Both oldest first.
 */
export const FeedbackResponse = z.looseObject({
	findings: z.array(
		z.looseObject({
			...FindingRef.shape,
			...Finding.pick({ verdict: true, severity: true, file: true, line: true, title: true, detail: true }).shape,
			outcome: StoredOutcome.nullable(),
		}),
	),
	comments: z.array(ReviewComment),
});
export type FeedbackResponse = z.infer<typeof FeedbackResponse>;
