// The review measures (specs/review-measures.md, behaviors 15–18) on a fixed set with known answers.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Outcome, OutcomeSource } from "../../runner/schemas/feedback.ts";
import type { ReviewOutcome, Verdict } from "../../runner/schemas/review.ts";
import { firstRounds, measures, median } from "./measures.ts";
import type { MeasuredFinding, MeasuredOutcome, MeasuredPull, MeasuredReview } from "./schemas/d1.ts";

/** A fixed set, written one pull request at a time. */
function set() {
	const input = { pulls: [] as MeasuredPull[], reviews: [] as MeasuredReview[], findings: [] as MeasuredFinding[], outcomes: [] as MeasuredOutcome[] };
	return {
		input,
		pull: (pr: number, over: Partial<MeasuredPull> = {}) => void input.pulls.push({ pr, reverted_at: null, ...over }),
		review: (pr: number, id: string, round: number, outcome: ReviewOutcome, preset: string | null = "pipeline") => void input.reviews.push({ id, pr, round, outcome, preset }),
		finding: (pr: number, review_id: string, seq: number, over: Partial<MeasuredFinding> = {}) => void input.findings.push({ pr, review_id, seq, verdict: "bug", agreed: true, carried_from: null, ...over }),
		outcome: (review_id: string, seq: number, outcome: Outcome, source: OutcomeSource = "review") => void input.outcomes.push({ review_id, seq, outcome, source }),
	};
}

const none = { fixed: 0, wrong: 0, unimportant: 0, open: 0, total: 0 };

test("a fixed set gives the known answers for each preset", () => {
	const s = set();
	// #1: one bug fixed after the first round, one wrong; clean in the second. A nit fixed, a rejected finding.
	s.pull(1);
	s.review(1, "a1", 1, "fix");
	s.finding(1, "a1", 1);
	s.finding(1, "a1", 2);
	s.finding(1, "a1", 3, { verdict: "nit" });
	s.finding(1, "a1", 4, { agreed: false });
	s.outcome("a1", 1, "open");
	s.outcome("a1", 1, "fixed");
	s.outcome("a1", 2, "wrong", "reply");
	s.outcome("a1", 2, "fixed");
	s.outcome("a1", 3, "fixed", "console");
	s.review(1, "a2", 2, "done");
	s.finding(1, "a2", 1, { carried_from: { review_id: "a1", seq: 1 }, agreed: false });
	s.finding(1, "a2", 2, { carried_from: { review_id: "a1", seq: 2 }, agreed: false });
	s.finding(1, "a2", 3, { verdict: "pre_existing" });
	// #2: clean at once, then reverted.
	s.pull(2, { reverted_at: 5 });
	s.review(2, "b1", 1, "done");
	// #3: a bug through all three rounds, one finding, still open at the cap; another didn't matter.
	s.pull(3);
	for (const [n, id] of ["c1", "c2", "c3"].entries()) {
		s.review(3, id, n + 1, n === 2 ? "done" : "fix");
		s.finding(3, id, 1, { carried_from: n === 0 ? null : { review_id: n === 1 ? "c1" : "c2", seq: 1 } });
	}
	s.finding(3, "c2", 2);
	s.outcome("c1", 1, "open");
	s.outcome("c2", 2, "unimportant", "console");
	// #4: every review failed.
	s.pull(4);
	s.review(4, "d1", 1, "failed");
	// #5 and #6: another preset, and from before the preset was stored.
	s.pull(5);
	s.review(5, "e1", 1, "done", "bare");
	s.finding(5, "e1", 1);
	s.pull(6);
	s.review(6, "f1", 1, "failed", null);
	// Not merged in the period, so not in `pulls`: its rows count nowhere.
	s.review(7, "g1", 1, "done");
	s.finding(7, "g1", 1);
	s.outcome("g1", 1, "fixed");

	const [pipeline, bare, unknown, ...more] = measures(s.input);
	assert.deepEqual(more, []);
	assert.deepEqual(pipeline, {
		preset: "pipeline",
		pulls: 4,
		bugs: { fixed: 1, wrong: 1, unimportant: 1, open: 1, total: 4 },
		nits: { ...none, fixed: 1, total: 1 },
		preExisting: { ...none, open: 1, total: 1 },
		rounds: { median: 1.5, passed: 2, never: 1 },
		passedFirst: { count: 1, of: 3 },
		reverted: { count: 1, of: 3 },
		notFullyReviewed: { count: 1, of: 4 },
	});
	assert.deepEqual(bare, {
		preset: "bare", pulls: 1, bugs: { ...none, open: 1, total: 1 }, nits: none, preExisting: none,
		rounds: { median: null, passed: 0, never: 1 }, passedFirst: { count: 0, of: 1 }, reverted: { count: 0, of: 1 }, notFullyReviewed: { count: 0, of: 1 },
	});
	// Zero totals: no completed review, so nothing to divide by.
	assert.deepEqual(unknown, {
		preset: null, pulls: 1, bugs: none, nits: none, preExisting: none,
		rounds: { median: null, passed: 0, never: 0 }, passedFirst: { count: 0, of: 0 }, reverted: { count: 0, of: 0 }, notFullyReviewed: { count: 1, of: 1 },
	});
});

test("nothing merged gives no presets", () => {
	assert.deepEqual(measures(set().input), []);
	const s = set();
	s.pull(1);
	assert.deepEqual(measures(s.input), [], "a pull request with no review counts nowhere");
});

test("a pull request counts for the preset of its first review", () => {
	const s = set();
	s.pull(1);
	s.review(1, "a", 1, "done", "bare");
	s.review(1, "b", 1, "done", "pipeline");
	s.finding(1, "b", 1);
	assert.deepEqual(measures(s.input).map((m) => [m.preset, m.pulls, m.bugs.total]), [["bare", 1, 1]]);
});

test("the four outcomes add up to every confirmed finding of each kind", () => {
	const s = set();
	s.pull(1);
	s.review(1, "a", 1, "done");
	const kinds: Verdict[] = ["bug", "nit", "pre_existing"];
	const outcomes: (Outcome | null)[] = ["fixed", "wrong", "unimportant", "open", null];
	let seq = 0;
	for (const verdict of kinds)
		for (const o of outcomes) {
			s.finding(1, "a", ++seq, { verdict });
			if (o) s.outcome("a", seq, o);
		}
	const [m] = measures(s.input);
	for (const got of [m?.bugs, m?.nits, m?.preExisting]) assert.deepEqual(got, { fixed: 1, wrong: 1, unimportant: 1, open: 2, total: 5 });
});

test("rounds end with the first round of reviews; a follow-up's don't add to them", () => {
	const r = (id: string, round: number, outcome: ReviewOutcome): MeasuredReview => ({ id, pr: 1, round, outcome, preset: null });
	const ids = (...reviews: MeasuredReview[]) => firstRounds(reviews).map((x) => x.id).join("");
	assert.equal(ids(), "");
	assert.equal(ids(r("a", 1, "failed")), "");
	assert.equal(ids(r("a", 1, "fix"), r("b", 2, "fix"), r("c", 3, "done"), r("d", 1, "fix"), r("e", 2, "done")), "abc");
	assert.equal(ids(r("a", 1, "fix"), r("b", 1, "done")), "a", "the first task stopped, so the next one's count starts afresh");
	assert.equal(ids(r("a", 1, "fix"), r("b", 2, "failed"), r("c", 2, "done")), "a", "a failed review ends them");
	assert.equal(ids(r("a", 1, "failed"), r("b", 1, "done")), "b", "and is never counted");
});

test("a pull request that passes only in its follow-up never got there", () => {
	const s = set();
	s.pull(1);
	s.review(1, "a", 1, "done");
	s.finding(1, "a", 1);
	s.review(1, "b", 1, "done");
	assert.deepEqual(measures(s.input)[0]?.rounds, { median: null, passed: 0, never: 1 });
});

test("the median of an even count is the mean of the two in the middle", () => {
	assert.deepEqual([median([]), median([3]), median([3, 1]), median([5, 1, 2])], [null, 3, 2, 2]);
});
