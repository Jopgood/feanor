// The incident eval's score, its report's texts and its money, without running anything.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createPurse } from "./eval-budget.ts";
import { loadCases } from "./eval-case.ts";
import { compareText, reportText, scoreCase, scoreEval, verdictProblem } from "./eval-score.ts";
import type { CaseResult, EvalReport, FindingVerdict } from "./schemas/eval.ts";
import type { Finding } from "./schemas/review.ts";

const finding = (seq: number, over: Partial<Finding> = {}): Finding => ({ seq, lens: "regressions", verdict: "bug", severity: "high", file: "a.ts", line: 2, title: `Problem ${seq}`, detail: "It breaks.", agreed: true, votes_real: 3, votes: [], carried_from: null, ...over });
const said = (seq: number, known: string | null, verdict: FindingVerdict["verdict"] = null): FindingVerdict => ({ seq, known, verdict, reason: "Because." });
const result = (over: Partial<CaseResult> = {}): CaseResult => ({ id: "one", pull: "https://github.com/o/r/pull/7", base: "b", head: "h", known: [{ id: "x", title: "X" }, { id: "y", title: "Y" }], status: "reviewed", cost_usd: 4, judge_cost_usd: 0.5, duration_ms: 60_000, rules: ["AGENTS.md"], findings: [], ...over });
const report = (cases: CaseResult[], over: Partial<EvalReport> = {}): EvalReport => ({ created_at: "2026-12-27T00:00:00Z", commit: "c".repeat(40), changed: false, preset: "pipeline", settings: { model: "opus", effort: null, lenses: ["regressions"], verifiers: 3, quorum: 2, budget_usd: 10 }, nits: true, set: null, rules: null, judge_model: "opus", budget_usd: 50, cases, ...over });

test("a bug is caught only by a confirmed bug; voted down or confirmed as less, it is a near miss", () => {
	const down = finding(2, { agreed: false, votes_real: 1 });
	const s = (findings: Finding[], verdicts: FindingVerdict[]) => {
		const { caught, near, missed, bugs, wrong } = scoreCase(result({ findings }), verdicts);
		return { caught, near, missed, bugs, wrong };
	};
	assert.deepEqual(s([finding(1), down], [said(1, "x"), said(2, "y")]), { caught: ["x"], near: ["y"], missed: [], bugs: 1, wrong: 0 });
	for (const verdict of ["nit", "pre_existing"] as const) assert.deepEqual(s([finding(1, { verdict })], [said(1, "x")]), { caught: [], near: ["x"], missed: ["y"], bugs: 0, wrong: 0 });
	// Found both ways, it is caught, once.
	assert.deepEqual(s([finding(1), down, finding(3)], [said(1, "x"), said(2, "x"), said(3, "x")]), { caught: ["x"], near: [], missed: ["y"], bugs: 2, wrong: 0 });
	assert.deepEqual(s([finding(1), finding(2)], [said(1, null, "wrong"), said(2, null, "plausible")]), { caught: [], near: [], missed: ["x", "y"], bugs: 2, wrong: 1 });
});

test("a failed case and one that didn't run are in no rate, but their cost is", () => {
	const cases = [result({ findings: [finding(1)] }), result({ id: "two", status: "failed", reason: "it broke" }), result({ id: "three", status: "not_run", cost_usd: 0, judge_cost_usd: 0, duration_ms: 0 })];
	const s = scoreEval({ cases }, { one: [said(1, "x")] });
	assert.deepEqual([s.known, s.caught, s.near, s.bugs, s.wrong, s.cost, s.ms], [2, 1, 0, 1, 0, 9, 120_000]);
	const text = reportText({ report: report(cases), verdicts: { one: [said(1, "x")] } });
	assert.match(text, /\| pipeline \| 1 of 2 \(50%\) \| 0 \| 0 of 1 \(0%\) \| \$9\.00 of \$50\.00 \|/);
	assert.match(text, /- #7 failed: it broke/);
	assert.match(text, /#7 not run/);
	assert.match(reportText({ report: report([result({ status: "failed" })]), verdicts: {} }), /\| pipeline \| No data \| 0 \| No data \|/);
});

test("verdicts have to cover every finding, once, with bugs the case has", () => {
	const c = result({ findings: [finding(1), finding(2, { agreed: false })] });
	assert.equal(verdictProblem(c, [said(1, null, "plausible"), said(2, null)]), null);
	assert.match(verdictProblem(c, [said(1, "x")]) ?? "", /finding 2 has no verdict/);
	assert.match(verdictProblem(c, [said(1, "x"), said(2, "z")]) ?? "", /names a bug the case doesn't have/);
	assert.match(verdictProblem(c, [said(1, null), said(2, null)]) ?? "", /finding 1 is a confirmed bug/);
	assert.match(verdictProblem(c, [said(1, "x"), said(1, "y"), said(2, null)]) ?? "", /more than one/);
	assert.match(verdictProblem(c, [said(1, "x"), said(2, null), said(3, null)]) ?? "", /no finding of the review/);
});

test("the report says what it ran with, and can't be broken by a finding's text", () => {
	const findings = [finding(1, { title: "a | b\n<img src=x>" })];
	const text = reportText({ report: report([result({ findings, saw_checkout: true })], { set: "review.quorum=3", rules: "my-rules", changed: true }), verdicts: { one: [said(1, null, "wrong")] } });
	assert.match(text, /a \\\| b &lt;img src=x>/);
	assert.match(text, /`review\.quorum=3`/);
	assert.match(text, /from `my-rules`, not the case's own/);
	assert.match(text, /uncommitted changes/);
	assert.match(text, /Check these by hand.*#7/);
});

test("a comparison counts only the cases both runs finished", () => {
	const one = result({ findings: [finding(1), finding(2, { agreed: false })] });
	const before = { report: report([one, result({ id: "two", findings: [finding(1)] })]), verdicts: { one: [said(1, null, "wrong"), said(2, "x")], two: [said(1, "y")] } };
	const after = { report: report([one, result({ id: "two", status: "failed" })], { set: "effort=high" }), verdicts: { one: [said(1, "x"), said(2, null)] } };
	const text = compareText(before, after);
	assert.match(text, /1 case finished in both; left out here: `two`/);
	assert.match(text, /\| Known bugs caught \| 0 of 2 \(0%\) \| 1 of 2 \(50%\) \| \+1 \|/);
	assert.match(text, /\| Near misses \| 1 \| 0 \| -1 \|/);
	assert.match(text, /\| Wrong findings \| 1 of 1 \(100%\) \| 0 of 1 \(0%\) \| -100 points \|/);
	assert.match(text, /- #7 `x`: near miss → caught/);
	assert.match(text, /- Changed setting: none → `effort=high`/);
});

test("cases that run together can't reserve more than the eval has", async () => {
	const purse = createPurse(25);
	assert.deepEqual([await purse.take(12, 3), await purse.take(12, 3)], [12, 12]);
	let third: number | null | undefined;
	const waiting = purse.take(12, 3).then((n) => (third = n));
	await new Promise((r) => setTimeout(r, 5));
	assert.equal(third, undefined, "waits for a running case to give some back");
	purse.settle(12, 4); // 1 + 8 left
	await new Promise((r) => setTimeout(r, 5));
	assert.equal(third, undefined);
	purse.settle(12, 12); // Nothing runs any more: it gets what there is.
	await waiting;
	assert.equal(third, 9);
	purse.settle(9, 8);
	assert.equal(await purse.take(12, 3), null);
});

test("the repository's cases hold the six known bugs", () => {
	const cases = loadCases(join(import.meta.dirname, "../../evals/review"));
	assert.deepEqual(cases.flatMap((c) => c.bugs.map((b) => `#${c.number} ${b.fixed_in.split("/").at(-1)}`)).sort(), ["#106 133", "#106 139", "#24 131", "#30 138", "#79 139", "#87 139"]);
	assert.ok(cases.every((c) => c.repo === "Jopgood/feanor"));
	// What the review sees says nothing about the fix.
	for (const c of cases) for (const b of c.bugs) assert.ok(![c.title, c.description, c.request].some((t) => t.includes(b.fix) || t.includes(b.fixed_in)));
});
