// The review measures (specs/review-measures.md, behaviors 15–18), pure: what the reviews of merged
// pull requests came to, for each preset. reviews-api.ts reads the rows.
//
// A pull request counts for the preset of its first review, so it is never in two columns.
import type { FindingRef } from "../../runner/schemas/feedback.ts";
import type { Verdict } from "../../runner/schemas/review.ts";
import { currentOutcome } from "./data/outcomes.ts";
import { firstReported } from "./data/reviews.ts";
import type { MeasuredFinding, MeasuredPull, MeasuredReview } from "./schemas/d1.ts";
import type { MeasureInput, OutcomeShares, PresetMeasures, Rate } from "./types/measures.ts";

/** One pull request with its reviews and its confirmed findings, each once, as first reported. */
interface Reviewed {
	pull: MeasuredPull;
	reviews: MeasuredReview[];
	confirmed: MeasuredFinding[];
	/** The reviews that ended with a confirmed bug, one checked again included. */
	withBugs: Set<string>;
}

const completed = (r: MeasuredReview): boolean => r.outcome !== "failed";

/** The middle value, or the mean of the two in the middle. Null for none. */
export function median(values: readonly number[]): number | null {
	const sorted = values.toSorted((a, b) => a - b);
	const [low, high] = [sorted[Math.floor((sorted.length - 1) / 2)], sorted[Math.floor(sorted.length / 2)]];
	return low === undefined || high === undefined ? null : (low + high) / 2;
}

/**
 * The completed reviews of a pull request's first round of reviews (behavior 17). It starts with the
 * first one that completed, and ends with one that sent nothing back (`done`), or before one that failed
 * or that counts its rounds afresh, as a follow-up's does.
 */
export function firstRounds(reviews: readonly MeasuredReview[]): MeasuredReview[] {
	const start = reviews.findIndex(completed);
	const out: MeasuredReview[] = [];
	for (const r of start < 0 ? [] : reviews.slice(start)) {
		const last = out.at(-1);
		if (last && (last.outcome === "done" || !completed(r) || r.round <= last.round)) break;
		out.push(r);
	}
	return out;
}

/** How many completed reviews it took until one had no open bugs, or null when none did. */
function roundsToPass({ reviews, withBugs }: Reviewed): number | null {
	const passed = firstRounds(reviews).findIndex((r) => !withBugs.has(r.id));
	return passed < 0 ? null : passed + 1;
}

const keyOf = (f: FindingRef): string => `${f.review_id}/${f.seq}`;

const rate = <T>(of: readonly T[], counts: (t: T) => boolean): Rate => ({ count: of.filter(counts).length, of: of.length });

function group<T, K>(items: readonly T[], key: (t: T) => K): Map<K, T[]> {
	const out = new Map<K, T[]>();
	for (const t of items) {
		const of = out.get(key(t));
		if (of) of.push(t);
		else out.set(key(t), [t]);
	}
	return out;
}

/** Each preset's measures: the one with the most pull requests first, and those with no preset last. */
export function measures({ pulls, reviews, findings, outcomes }: MeasureInput): PresetMeasures[] {
	const reviewsOf = group(reviews, (r) => r.pr);
	const findingsOf = group(findings, (f) => f.pr);
	const history = group(outcomes, keyOf);
	const reviewed = pulls.flatMap((pull): Reviewed[] => {
		const mine = reviewsOf.get(pull.pr);
		if (!mine) return [];
		const found = findingsOf.get(pull.pr) ?? [];
		const first = firstReported(found);
		return [{ pull, reviews: mine, confirmed: found.filter((f) => f.agreed && first(f) === f), withBugs: new Set(found.filter((f) => f.agreed && f.verdict === "bug").map((f) => f.review_id)) }];
	});

	const shares = (of: readonly Reviewed[], verdict: Verdict): OutcomeShares => {
		const out: OutcomeShares = { fixed: 0, wrong: 0, unimportant: 0, open: 0, total: 0 };
		for (const f of of.flatMap((p) => p.confirmed)) {
			if (f.verdict !== verdict) continue;
			out[currentOutcome(history.get(keyOf(f)) ?? [])?.outcome ?? "open"]++;
			out.total++;
		}
		return out;
	};

	const measured = [...group(reviewed, (p) => p.reviews[0]?.preset ?? null)].map(([preset, all]): PresetMeasures => {
		const finished = all.filter((p) => p.reviews.some(completed));
		const rounds = finished.map(roundsToPass);
		const passed = rounds.filter((n) => n !== null);
		return {
			preset,
			pulls: all.length,
			bugs: shares(all, "bug"),
			nits: shares(all, "nit"),
			preExisting: shares(all, "pre_existing"),
			rounds: { median: median(passed), passed: passed.length, never: rounds.length - passed.length },
			passedFirst: { count: rounds.filter((n) => n === 1).length, of: finished.length },
			reverted: rate(finished, (p) => p.pull.reverted_at !== null),
			notFullyReviewed: { count: all.length - finished.length, of: all.length },
		};
	});
	return measured.sort((a, b) => Number(a.preset === null) - Number(b.preset === null) || b.pulls - a.pulls || (a.preset ?? "").localeCompare(b.preset ?? ""));
}
