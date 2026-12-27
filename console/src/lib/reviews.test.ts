import assert from "node:assert/strict";
import { test } from "node:test";
import type { PresetMeasures } from "../data/reviews.ts";
import { periodDays, reviewSearch } from "./review-period.ts";
import { BUG_ROWS, fileUrl, OTHER_GROUPS, outcomeLabel, rateCell, roundsCell, setBy } from "./reviews.ts";

test("a rate shows its counts, and No data for a total of 0", () => {
	assert.deepEqual(rateCell({ count: 3, of: 8 }), { value: "38%", detail: "3 of 8" });
	assert.deepEqual(rateCell({ count: 0, of: 4 }), { value: "0%", detail: "0 of 4" });
	assert.deepEqual(rateCell({ count: 0, of: 0 }), { value: "No data", detail: null });
});

test("rounds show the median and how many never passed", () => {
	assert.deepEqual(roundsCell({ median: 1.5, passed: 2, never: 1 }), { value: "1.5", detail: "1 of 3 never passed" });
	assert.deepEqual(roundsCell({ median: null, passed: 0, never: 2 }), { value: "None passed", detail: "2 of 2 never passed" });
	assert.deepEqual(roundsCell({ median: null, passed: 0, never: 0 }), { value: "No data", detail: null });
});

test("each row reads its own measure", () => {
	const shares = (n: number) => ({ fixed: n, wrong: n + 1, unimportant: n + 2, open: n + 3, total: 100 });
	const m: PresetMeasures = {
		preset: "pipeline", pulls: 9, bugs: shares(1), nits: shares(11), preExisting: shares(21),
		rounds: { median: 2, passed: 5, never: 1 }, passedFirst: { count: 31, of: 100 }, reverted: { count: 32, of: 100 }, notFullyReviewed: { count: 33, of: 100 },
	};
	assert.deepEqual(BUG_ROWS.map((r) => r.cell(m).value), ["1%", "2%", "3%", "4%", "2", "31%", "32%", "33%"]);
	assert.deepEqual(OTHER_GROUPS.map((g) => g.rows.map((r) => r.cell(m).value)), [["11%", "12%", "13%", "14%"], ["21%", "22%", "23%", "24%"]]);
});

test("a finding reads as open, then as how its pull request ended", () => {
	const label = (...args: Parameters<typeof outcomeLabel>) => outcomeLabel(...args).label;
	assert.deepEqual([label(null, "open"), label("open", "open"), label("wrong", "open")], ["Open", "Open", "Wrong"]);
	assert.deepEqual([label(null, "merged"), label("open", "merged"), label("fixed", "merged"), label("unimportant", "merged")], ["Left open at merge", "Left open at merge", "Fixed", "Didn't matter"]);
	assert.deepEqual([label(null, "closed"), label("fixed", "closed")], ["Closed without merging", "Closed without merging"]);
});

test("an outcome says who or what set it", () => {
	assert.equal(setBy({ source: "review", set_by: null }), "by a later review");
	assert.equal(setBy({ source: "implement", set_by: null }), "by the stage that fixed it");
	assert.equal(setBy({ source: "reply", set_by: "ada" }), "by ada in a reply");
	assert.equal(setBy({ source: "console", set_by: "james" }), "by james in the console");
});

test("the period is 30 days, 90 days or all time, and anything else is the default", () => {
	assert.deepEqual([periodDays("30"), periodDays("90"), periodDays("all")], [30, 90, null]);
	assert.deepEqual(["90", "all", "7", ""].map((v) => reviewSearch.days.parseServerSide(v)), ["90", "all", "30", "30"]);
});

test("a finding links to its line at the commit the review read", () => {
	assert.equal(fileUrl("o/r", { head_sha: "abc", file: "src/a b#1.ts", line: 4 }), "https://github.com/o/r/blob/abc/src/a%20b%231.ts#L4");
	assert.equal(fileUrl("o/r", { head_sha: "abc", file: "README.md", line: null }), "https://github.com/o/r/blob/abc/README.md");
});
