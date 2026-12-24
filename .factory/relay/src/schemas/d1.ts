// D1 rows, for the columns each query selects (migrations/).
import * as z from "zod";
import { Finding, Review } from "../../../runner/schemas/review.ts";
import { StepRecord } from "../../../runner/schemas/step.ts";
import { Span, Trace } from "../../../runner/schemas/trace.ts";

/** A 0 or 1 column, as a boolean. */
const flag = z.number().transform((n) => n !== 0);
/** A column of JSON text; pipe it to the schema of what it holds. */
const json = z.string().transform((s): unknown => JSON.parse(s));

export const WorkspaceRow = z.looseObject({
	app_token_enc: z.string(),
	refresh_token_enc: z.string().nullish(),
	app_user_id: z.string().nullish(),
	expires_at: z.number().nullish(),
});
export type WorkspaceRow = z.infer<typeof WorkspaceRow>;

/** `SELECT github_installation_id AS id`. */
export const InstallationIdRow = z.looseObject({ id: z.number() });

export const RepoRow = z.looseObject({ repo: z.string() });

export const OrgRow = z.looseObject({ linear_org_id: z.string() });

/** A task's repository and tracking issue. */
export const SessionRow = z.looseObject({ repo: z.string(), tracking_issue: z.number().nullable() });
export type SessionRow = z.infer<typeof SessionRow>;

/** The Linear issue and agent session for a tracking issue. */
export const AgentSessionRow = z.looseObject({
	linear_issue_id: z.string(),
	agent_session_id: z.string().nullish(),
});
export type AgentSessionRow = z.infer<typeof AgentSessionRow>;

export const LinkRow = z.looseObject({
	linear_org_id: z.string(),
	linear_team_id: z.string(),
	linear_project_id: z.string(),
	repo: z.string(),
});
export type LinkRow = z.infer<typeof LinkRow>;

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

/** A `reviews` row, with `full_diff` as the runner sent it. */
export const ReviewRow = z.looseObject({ ...Review.shape, repo: z.string(), full_diff: flag, created_at: z.number() });

/** A `findings` row, with `agreed`, `votes` and `carried_from` as the runner sent them. */
export const FindingRow = z.looseObject({
	...Finding.shape,
	review_id: z.string(),
	agreed: flag,
	votes: json.pipe(Finding.shape.votes),
	carried_from: z.string().nullable().transform((s): unknown => (s === null ? null : JSON.parse(s))).pipe(Finding.shape.carried_from),
});

/** `SELECT head_sha FROM reviews`. */
export const HeadRow = z.looseObject({ head_sha: z.string() });
