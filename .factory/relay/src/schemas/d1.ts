// D1 rows, for the columns each query selects (migrations/).
import * as z from "zod";
import { CommentAnswer, CommentRef, Outcome, OutcomeSource, ReviewComment, StoredOutcome } from "../../../runner/schemas/feedback.ts";
import { Finding, Review, ReviewSettings } from "../../../runner/schemas/review.ts";
import { StepRecord } from "../../../runner/schemas/step.ts";
import { Span, Trace } from "../../../runner/schemas/trace.ts";

/** A 0 or 1 column, as a boolean. */
const flag = z.number().transform((n) => n !== 0);
/** A column of JSON text; pipe it to the schema of what it holds. */
const json = z.string().transform((s): unknown => JSON.parse(s));

/** A `connections` row's credentials. */
export const ConnectionRow = z.looseObject({
	secret_enc: z.string(),
	refresh_enc: z.string().nullish(),
	bot_user_id: z.string().nullish(),
	expires_at: z.number().nullish(),
});
export type ConnectionRow = z.infer<typeof ConnectionRow>;

/** `SELECT github_installation_id AS id`. */
export const InstallationIdRow = z.looseObject({ id: z.number() });

export const RepoRow = z.looseObject({ repo: z.string() });

/** `SELECT account FROM connections`. */
export const AccountRow = z.looseObject({ account: z.string() });

/** A `task_origins` row. */
export const OriginRow = z.looseObject({
	integration: z.string(),
	external_ref: z.string(),
	repo: z.string(),
	issue: z.number().nullable(),
	external_session: z.string().nullable(),
	thread: z.string().nullable(),
	account: z.string().nullable(),
	url: z.string().nullable(),
});
export type OriginRow = z.infer<typeof OriginRow>;

/** A `routes` row. */
export const RouteRow = z.looseObject({ scope: z.string(), repo: z.string(), input: flag, output_events: z.string() });
export type RouteRow = z.infer<typeof RouteRow>;

/** A route that has output events, with its account. */
export const OutputRow = z.looseObject({ integration: z.string(), account: z.string(), scope: z.string(), console: z.string().nullable() });
export type OutputRow = z.infer<typeof OutputRow>;

/** A `step_tasks` row. */
export const StepTaskRow = z.looseObject({
	parent_issue: z.number(),
	step: z.number(),
	issue: z.number(),
	title: z.string(),
	external_ref: z.string().nullable(),
	spec: z.string().nullable(),
	started_at: z.number().nullable(),
	/** The step's own origin, when it has a row: the integration and the item's page there. */
	origin: z.string().nullable(),
	origin_url: z.string().nullable(),
});
export type StepTaskRow = z.infer<typeof StepTaskRow>;

/** `SELECT issue FROM task_origins`. */
export const IssueRow = z.looseObject({ issue: z.number() });

/** An `uploads` row. */
export const UploadRow = z.looseObject({
	id: z.string(),
	repo: z.string(),
	issue: z.number().nullable(),
	type: z.string(),
	bytes: z.number(),
	created_by: z.string(),
	created_at: z.number(),
});
export type UploadRow = z.infer<typeof UploadRow>;

/** `SELECT 1 …`: only whether a row came back. */
export const AnyRow = z.looseObject({});

/** `SELECT count(*) AS n`. */
export const CountRow = z.looseObject({ n: z.number() });

/** A `steps` row, without `id` and `repo`: the step record the runner posted. */
export const StepRow = StepRecord;

/** `SELECT budget_usd FROM budgets`. */
export const BudgetRow = z.looseObject({ budget_usd: z.number() });

/** A `traces` row. */
export const TraceRow = z.looseObject({ ...Trace.shape, repo: z.string(), transcript_bytes: z.number().nullable(), created_at: z.number() });
export type TraceRow = z.infer<typeof TraceRow>;

/** A `traces` row in a list. */
export const TraceSummaryRow = z.looseObject({
	id: z.string(),
	issue: z.number(),
	run_id: z.string(),
	stage: z.string(),
	model: z.string(),
	status: Trace.shape.status,
	started_at: z.number(),
	duration_ms: z.number(),
	cost_usd: z.number().nullable(),
});
export type TraceSummaryRow = z.infer<typeof TraceSummaryRow>;

/** A `spans` row, with `error` and `lines` as the runner sent them. */
export const SpanRow = z.looseObject({
	...Span.shape,
	trace_id: z.string(),
	error: flag,
	lines: json.pipe(Span.shape.lines),
});

/** `SELECT id, repo FROM traces`. */
export const ExpiredTraceRow = z.looseObject({ id: z.string(), repo: z.string() });
export type ExpiredTraceRow = z.infer<typeof ExpiredTraceRow>;

/** An activity row's ID and the trace found for it. */
export const RowTraceRow = z.looseObject({ id: z.string(), trace_id: z.string().nullable() });

/** A `reviews` row, with `full_diff` and `settings` as the runner sent them. */
export const ReviewRow = z.looseObject({
	...Review.shape,
	repo: z.string(),
	full_diff: flag,
	settings: z.string().nullable().transform((s): unknown => (s === null ? null : JSON.parse(s))).pipe(ReviewSettings.nullable()),
	created_at: z.number(),
});
export type ReviewRow = z.infer<typeof ReviewRow>;

/** `SELECT pr, issue FROM reviews`. */
export const ReviewedPullRow = z.looseObject({ pr: z.number(), issue: z.number() });

/** A `findings` row, with `agreed`, `votes` and `carried_from` as the runner sent them. */
export const FindingRow = z.looseObject({
	...Finding.shape,
	review_id: z.string(),
	agreed: flag,
	votes: json.pipe(Finding.shape.votes),
	carried_from: z.string().nullable().transform((s): unknown => (s === null ? null : JSON.parse(s))).pipe(Finding.shape.carried_from),
});
export type FindingRow = z.infer<typeof FindingRow>;

/** A `finding_outcomes` row. */
export const OutcomeRow = z.looseObject({
	...StoredOutcome.shape,
	review_id: z.string(),
	seq: z.number(),
	/** The reply it was read from, in `review_comments`. */
	comment_kind: CommentRef.shape.kind.nullable(),
	comment_id: z.number().nullable(),
});
export type OutcomeRow = z.infer<typeof OutcomeRow>;

/** A `review_comments` row, without its answer. */
export const CommentRow = z.looseObject({ ...ReviewComment.omit({ finding: true }).shape, review_id: z.string().nullable(), seq: z.number().nullable() });

/** A whole `review_comments` row. The answer is null until a run handles it. */
export const AnsweredCommentRow = z.looseObject({
	...CommentRow.shape,
	pr: z.number(),
	result: CommentAnswer.shape.result.nullable(),
	note: z.string().nullable(),
	commit_sha: z.string().nullable(),
	trace_id: z.string().nullable(),
});
export type AnsweredCommentRow = z.infer<typeof AnsweredCommentRow>;

/** `SELECT kind, github_id FROM review_comments`. */
export const CommentKeyRow = z.looseObject({ kind: z.string(), github_id: z.number() });

/** `SELECT pr FROM pull_requests`. */
export const PullNumberRow = z.looseObject({ pr: z.number() });

/** A merged `pull_requests` row that may still be reverted. */
export const MergedPullRow = z.looseObject({ pr: z.number(), merged_at: z.number(), merge_sha: z.string().nullable(), read_to: z.number() });
export type MergedPullRow = z.infer<typeof MergedPullRow>;

/** A `pull_requests` row, as a task's page reads it. */
export const PullRow = z.looseObject({ pr: z.number(), state: z.enum(["open", "merged", "closed"]), merged_at: z.number().nullable(), reverted_at: z.number().nullable() });
export type PullRow = z.infer<typeof PullRow>;

// ---------- what the measures read (measures.ts), of merged pull requests ----------

export const MeasuredPull = z.looseObject({ pr: z.number(), reverted_at: z.number().nullable() });
export type MeasuredPull = z.infer<typeof MeasuredPull>;

export const MeasuredReview = z.looseObject({ id: z.string(), pr: z.number(), round: z.number(), outcome: Review.shape.outcome, preset: z.string().nullable() });
export type MeasuredReview = z.infer<typeof MeasuredReview>;

export const MeasuredFinding = z.looseObject({ pr: z.number(), review_id: z.string(), seq: z.number(), verdict: Finding.shape.verdict, agreed: flag, carried_from: FindingRow.shape.carried_from });
export type MeasuredFinding = z.infer<typeof MeasuredFinding>;

export const MeasuredOutcome = z.looseObject({ review_id: z.string(), seq: z.number(), outcome: Outcome, source: OutcomeSource });
export type MeasuredOutcome = z.infer<typeof MeasuredOutcome>;

/** `SELECT id FROM traces`. */
export const TraceIdRow = z.looseObject({ id: z.string() });

/** `SELECT head_sha FROM reviews`. */
export const HeadRow = z.looseObject({ head_sha: z.string() });
