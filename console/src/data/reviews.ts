// Reviews (specs/review-measures.md): a repository's measures, a task's findings, their outcomes and the
// comments people left, and setting an outcome.
import { mutationOptions, type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { get, Ok, POLLED, repoApi, send } from "./client.ts";
import { keys } from "./keys.ts";

const Rate = z.looseObject({ count: z.number(), of: z.number() });
export type Rate = z.infer<typeof Rate>;

/** What happened to a kind of finding; the four add up to `total`. */
const OutcomeShares = z.looseObject({ fixed: z.number(), wrong: z.number(), unimportant: z.number(), open: z.number(), total: z.number() });
export type OutcomeShares = z.infer<typeof OutcomeShares>;

export const PresetMeasures = z.looseObject({
	/** Null for reviews from before the preset was stored. */
	preset: z.string().nullable(),
	/** Merged pull requests. */
	pulls: z.number(),
	bugs: OutcomeShares,
	nits: OutcomeShares,
	preExisting: OutcomeShares,
	rounds: z.looseObject({ median: z.number().nullable(), passed: z.number(), never: z.number() }),
	passedFirst: Rate,
	reverted: Rate,
	notFullyReviewed: Rate,
});
export type PresetMeasures = z.infer<typeof PresetMeasures>;

/** `GET /api/repos/:owner/:repo/reviews?days=`. */
export const ReviewMeasures = z.looseObject({
	/** How many pull requests were ever reviewed, merged or not. */
	reviewed: z.number(),
	presets: z.array(PresetMeasures),
});
export type ReviewMeasures = z.infer<typeof ReviewMeasures>;

export const Outcome = z.enum(["fixed", "wrong", "unimportant", "open"]);
export type Outcome = z.infer<typeof Outcome>;

const TraceRef = z.looseObject({ id: z.string().nullable(), status: z.enum(["stored", "expired", "missing"]) });
export type TraceRef = z.infer<typeof TraceRef>;
const FindingRef = z.looseObject({ review_id: z.string(), seq: z.number() });
export type FindingRef = z.infer<typeof FindingRef>;
const CommentRef = z.looseObject({ kind: z.enum(["review", "line"]), github_id: z.number() });

/** One outcome set for a finding, by the factory (`review`, `implement`) or a person (`reply`, `console`). Times are epoch ms. */
export const OutcomeSet = z.looseObject({
	outcome: Outcome,
	source: z.enum(["review", "implement", "reply", "console"]),
	set_by: z.string().nullable(),
	note: z.string().nullable(),
	commit_sha: z.string().nullable(),
	created_at: z.number(),
	trace: TraceRef,
	/** The reply it was read from. */
	comment: CommentRef.nullable(),
});
export type OutcomeSet = z.infer<typeof OutcomeSet>;

/** A confirmed finding, as first reported. */
export const Finding = z.looseObject({
	...FindingRef.shape,
	pr: z.number(),
	lens: z.string(),
	verdict: z.enum(["bug", "nit", "pre_existing"]),
	severity: z.enum(["high", "medium", "low"]),
	file: z.string(),
	line: z.number().nullable(),
	title: z.string(),
	detail: z.string(),
	round: z.number(),
	head_sha: z.string(),
	created_at: z.number(),
	trace: TraceRef,
	/** The one that counts. */
	outcome: OutcomeSet.nullable(),
	/** Every other one set, oldest first. */
	others: z.array(OutcomeSet),
});
export type Finding = z.infer<typeof Finding>;

export const ReviewComment = z.looseObject({
	...CommentRef.shape,
	pr: z.number(),
	author: z.string(),
	path: z.string().nullable(),
	line: z.number().nullable(),
	body: z.string(),
	url: z.string(),
	created_at: z.number(),
	finding: FindingRef.nullable(),
	/** What a run did about it; null until one handles it. */
	answer: z.looseObject({ result: z.enum(["changed", "unchanged"]), note: z.string().nullable(), commit_sha: z.string().nullable(), trace: TraceRef }).nullable(),
});
export type ReviewComment = z.infer<typeof ReviewComment>;

export const ReviewedPull = z.looseObject({ pr: z.number(), state: z.enum(["open", "merged", "closed"]), reverted_at: z.number().nullable() });
export type ReviewedPull = z.infer<typeof ReviewedPull>;

/** `GET /api/repos/:owner/:repo/tasks/:issue/reviews`. */
export const TaskReviews = z.looseObject({ pulls: z.array(ReviewedPull), findings: z.array(Finding), comments: z.array(ReviewComment) });
export type TaskReviews = z.infer<typeof TaskReviews>;

/** The measures of the last `days` days, or of all time. Merges show up within an hour, so this isn't polled. */
export const measuresQuery = (repo: string, days: number | null) =>
	queryOptions({
		queryKey: keys.repo(repo).reviews(days),
		queryFn: ({ signal }) => get(`${repoApi(repo, "reviews")}${days === null ? "" : `?days=${days}`}`, ReviewMeasures, signal),
		staleTime: 60_000,
		retry: false,
	});

export const taskReviewsQuery = (repo: string, issue: number) =>
	queryOptions({ queryKey: keys.repo(repo).taskReviews(issue), queryFn: ({ signal }) => get(repoApi(repo, "tasks", issue, "reviews"), TaskReviews, signal), ...POLLED });

/** Sets a finding's outcome: its task's findings change, and the repository's measures for every period. */
export const setOutcomeMutation = (client: QueryClient, repo: string, issue: number) =>
	mutationOptions({
		mutationFn: ({ finding, outcome, note }: { finding: FindingRef; outcome: Outcome; note: string }) =>
			send("POST", repoApi(repo, "findings", finding.review_id, finding.seq, "outcome"), Ok, { outcome, note }),
		onSuccess: () => Promise.all([keys.repo(repo).taskReviews(issue), keys.repo(repo).allReviews()].map((queryKey) => client.invalidateQueries({ queryKey }))),
	});

export const useSetOutcome = (repo: string, issue: number) => useMutation(setOutcomeMutation(useQueryClient(), repo, issue));
