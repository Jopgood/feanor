// The review measures (specs/review-measures.md, behaviors 15–18): what measures.ts reads and gives.
import type { MeasuredFinding, MeasuredOutcome, MeasuredPull, MeasuredReview } from "../schemas/d1.ts";

/** One repository's pull requests merged in the period, with everything reviews found in them. */
export interface MeasureInput {
	pulls: readonly MeasuredPull[];
	/** Oldest first. */
	reviews: readonly MeasuredReview[];
	findings: readonly MeasuredFinding[];
	/** In the order they were set. */
	outcomes: readonly MeasuredOutcome[];
}

/** `count` of `of`. There is no rate when `of` is 0. */
export interface Rate {
	count: number;
	of: number;
}

/** What happened to a kind of finding. The four add up to `total`. */
export interface OutcomeShares {
	fixed: number;
	wrong: number;
	unimportant: number;
	/** Left open at merge: no outcome, or `open`. */
	open: number;
	total: number;
}

/** The measures of the pull requests reviewed with one preset. */
export interface PresetMeasures {
	/** Null for reviews from before the preset was stored. */
	preset: string | null;
	/** Merged pull requests, those not fully reviewed included. */
	pulls: number;
	bugs: OutcomeShares;
	nits: OutcomeShares;
	preExisting: OutcomeShares;
	/** Of the pull requests with a completed review: those that got to no open bugs, how many reviews that took (the median), and those that never did. */
	rounds: { median: number | null; passed: number; never: number };
	passedFirst: Rate;
	reverted: Rate;
	notFullyReviewed: Rate;
}
