// What the console reads about reviews (reviews-api.ts). Times are epoch ms.
import type { CommentRef, FindingRef, StoredOutcome } from "../../../runner/schemas/feedback.ts";
import type { Finding } from "../../../runner/schemas/review.ts";
import type { AnsweredCommentRow, PullRow } from "../schemas/d1.ts";
import type { PresetMeasures } from "./measures.ts";
import type { StepTrace } from "./traces.ts";

/** `GET /api/repos/:owner/:repo/reviews?days=`. */
export interface ReviewMeasures {
	/** The period, by merge date. Null for all time. */
	days: number | null;
	/** How many pull requests were ever reviewed, merged or not. */
	reviewed: number;
	presets: PresetMeasures[];
}

/** One outcome set for a finding. `comment` is the reply it was read from. */
export type OutcomeView = Pick<StoredOutcome, "outcome" | "source" | "set_by" | "note" | "commit_sha" | "created_at"> & { trace: StepTrace; comment: CommentRef | null };

/** A confirmed finding, as first reported. */
export type FindingView = FindingRef &
	Pick<Finding, "lens" | "verdict" | "severity" | "file" | "line" | "title" | "detail"> & {
		pr: number;
		/** The review that first reported it: which round, the commit it read, when, and its trace. */
		round: number;
		head_sha: string;
		created_at: number;
		trace: StepTrace;
		/** The one that counts, or null. */
		outcome: OutcomeView | null;
		/** Every other one set, oldest first. */
		others: OutcomeView[];
	};

/** A recorded comment, and what a run did about it. */
export type CommentView = CommentRef &
	Pick<AnsweredCommentRow, "pr" | "author" | "path" | "line" | "body" | "url" | "created_at"> & {
		/** The finding it replies to. */
		finding: FindingRef | null;
		answer: { result: "changed" | "unchanged"; note: string | null; commit_sha: string | null; trace: StepTrace } | null;
	};

/** `GET /api/repos/:owner/:repo/tasks/:issue/reviews`. */
export interface TaskReviews {
	pulls: Pick<PullRow, "pr" | "state" | "merged_at" | "reverted_at">[];
	findings: FindingView[];
	comments: CommentView[];
}
