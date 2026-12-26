import assert from "node:assert/strict";
import { test } from "node:test";
import {
	bugsForState,
	chooseRoute,
	commentable,
	commonSeverity,
	completeVoters,
	countVotes,
	endMessage,
	filesToReview,
	fixAnswers,
	fixRuns,
	lineCommentBody,
	MAX_ITEMS,
	MAX_NEW,
	needsFullDiff,
	notesOf,
	openBugsOf,
	reviewBody,
	reviewMarker,
	roundsUsed,
	splitBugs,
	takeFindings,
	uniqueNotes,
	withReasons,
} from "./review.ts";
import { ReviewUpload, type Severity, type Verdict } from "./schemas/review.ts";
import type { MergedFinding, OpenBug } from "./schemas/review-files.ts";
import type { ReviewReport, VoteSet } from "./types/review.ts";

const finding = (id: string, over: Partial<MergedFinding> = {}): MergedFinding => ({ id, lens: "regressions", file: "a.ts", line: 3, title: `Problem ${id}`, detail: "It breaks.", verdict: "bug", severity: "high", ...over });
type V = [real: boolean, verdict?: Verdict, severity?: Severity];
/** One vote set per verifier, all on finding `id`. */
const votesOn = (id: string, ...votes: V[]): VoteSet[] => votes.map(([real, verdict, severity], i) => ({ verifier: i + 1, votes: new Map([[id, { real, verdict, severity, reason: "because" }]]) }));
const counted = (votes: V[], over: Partial<MergedFinding> = {}, open: OpenBug[] = []) => {
	const [f] = countVotes([finding("n1", over)], votesOn("n1", ...votes), 2, open);
	assert.ok(f);
	return [f.agreed, f.verdict, f.severity, f.votes_real];
};
const REVIEW_ID = "6f1c2f0e-3f0b-4c55-9a51-0d6b8a6e2b10";
const bug = (id: string, over: Partial<OpenBug> = {}): OpenBug => ({ id, lens: "security", severity: "high", file: "a.ts", line: 3, title: `Bug ${id}`, detail: "Anyone can read it.", votes_real: 3, votes: 3, review_id: REVIEW_ID, seq: 1, ...over });

test("votes: a quorum of real votes keeps a finding, and anything less rejects it", () => {
	const b: V = [true, "bug", "high"];
	const no: V = [false];
	assert.deepEqual(counted([b, b, b]), [true, "bug", "high", 3]);
	assert.deepEqual(counted([b, b, no]), [true, "bug", "high", 2]);
	// Rejected: it keeps what its finder said.
	assert.deepEqual(counted([b, no, no], { verdict: "nit", severity: "medium" }), [false, "nit", "medium", 1]);
	assert.deepEqual(counted([no, no, no]), [false, "bug", "high", 0]);
});

test("votes: split verdicts are a nit unless a quorum gives the same one", () => {
	const v = (verdict: Verdict): V => [true, verdict, "medium"];
	assert.equal(counted([v("bug"), v("bug"), v("nit")])[1], "bug");
	assert.equal(counted([v("pre_existing"), v("pre_existing"), v("bug")])[1], "pre_existing");
	assert.equal(counted([v("bug"), v("nit"), v("pre_existing")])[1], "nit");
	assert.equal(counted([v("bug"), v("pre_existing"), [false]])[1], "nit");
	// Real for two, but only one calls it a bug; the third's `bug` doesn't count, since it says it isn't real.
	assert.equal(counted([v("bug"), v("nit"), [false, "bug", "high"]])[1], "nit");
});

test("votes: severity is the most common among the votes for the verdict, and a tie takes the lower", () => {
	assert.equal(counted([[true, "bug", "high"], [true, "bug", "high"], [true, "bug", "low"]])[2], "high");
	assert.equal(counted([[true, "bug", "high"], [true, "bug", "medium"], [true, "nit", "high"]])[2], "medium");
	assert.equal(counted([[true, "bug", "low"], [true, "bug", "medium"], [true, "bug", "high"]])[2], "low");
	// A split with no vote for `nit` counts every real vote.
	assert.equal(counted([[true, "bug", "high"], [true, "pre_existing", "high"], [false]])[2], "high");
	assert.equal(commonSeverity([]), null);
});

test("votes: an open bug stays a bug while a quorum finds it real, whatever they call it, and closes otherwise", () => {
	const open = [bug("n1", { severity: "medium", title: "The first words", detail: "The first detail." })];
	assert.deepEqual(counted([[true, "nit", "low"], [true, "nit", "low"], [false]], {}, open), [true, "bug", "low", 2]);
	assert.equal(counted([[true, "bug", "high"], [false], [false]], {}, open)[0], false);
	const [f] = countVotes([finding("n1", { line: 40, title: "Other words" })], votesOn("n1", [true, "bug", "high"], [true, "bug", "high"]), 2, open);
	assert.deepEqual([f?.title, f?.detail, f?.line, f?.lens, f?.carried_from], ["The first words", "The first detail.", 40, "security", { review_id: REVIEW_ID, seq: 1 }]);
	const bugs = openBugsOf({ id: REVIEW_ID, round: 2 }, f ? [f] : [], open);
	assert.deepEqual([bugs[0]?.id, bugs[0]?.line], ["n1", 40]);
});

test("votes: what is stored fits the relay's schema, however long the texts are", () => {
	const long = "x".repeat(9000);
	const findings = countVotes([finding("n1", { title: `${long}\n${long}`, detail: long, file: long, lens: long }), finding("n2", { title: " \n " })], [{ verifier: 1, votes: new Map(["n1", "n2"].map((id) => [id, { real: true, verdict: "bug", severity: "low", reason: long }])) }], 1);
	const review = { id: REVIEW_ID, issue: 1, pr: 2, run_url: "local", round: 1, base_sha: "a".repeat(40), head_sha: "b".repeat(40), full_diff: true, outcome: "done" };
	assert.equal(ReviewUpload.safeParse({ review, findings }).success, true);
	assert.deepEqual(findings.map((f) => f.seq), [1, 2]);
});

test("a verifier that missed a finding isn't a complete voter", () => {
	const all: VoteSet = { verifier: 1, votes: new Map([["n1", { real: true, reason: "" }], ["n2", { real: false, reason: "" }]]) };
	const one: VoteSet = { verifier: 2, votes: new Map([["n1", { real: true, reason: "" }]]) };
	assert.equal(completeVoters(["n1", "n2"], [all, one]), 1);
	assert.equal(completeVoters(["n1"], [all, one]), 2);
});

test("a review takes at most 30 new findings, most severe first, and never leaves out an open bug", () => {
	const findings = [...Array.from({ length: 35 }, (_, i) => finding(`n${i}`, { severity: "low" })), finding("worst", { severity: "high" }), finding("r1-1", { severity: "low" })];
	const taken = takeFindings({ findings, dropped: 2 }, [bug("r1-1")]);
	assert.equal(taken.findings.length, MAX_NEW + 1);
	assert.deepEqual(taken.findings.slice(0, 2).map((f) => f.id), ["r1-1", "worst"]);
	assert.equal(taken.dropped, 2 + 6);
});

// ---------- rounds and the route ----------

const runs = (...stages: string[]) => stages.map((stage) => ({ url: "u", stage }));
const used = (stored: number, ...stages: string[]) => roundsUsed({ stored: [...Array.from({ length: stored }, () => ({ outcome: "fix" as const })), { outcome: "done" }, { outcome: "failed" }], runs: runs(...stages), review: "review", fix: "implement" });

test("rounds: the higher of the stored count and the task state's", () => {
	assert.equal(used(0, "implement", "review"), 0);
	assert.equal(used(1, "implement", "review"), 1);
	assert.equal(used(0, "implement", "review", "implement", "review"), 1);
	assert.equal(used(1, "implement", "review", "implement", "review", "implement", "review"), 2);
	assert.equal(used(2, "implement", "review", "implement", "review"), 2);
	// A review tried again, and a fix stage that waited in between, are each one round.
	assert.equal(used(0, "implement", "review", "review", "implement", "implement", "review"), 1);
	assert.equal(fixRuns({ runs: ["https://old"], review: "review", fix: false }), 0);
});

test("route: bugs go back while rounds are left, and nothing else ever does", () => {
	const cfg = { fix: "implement", max_rounds: 2 };
	assert.equal(chooseRoute(3, 0, cfg, "handoff"), "implement");
	assert.equal(chooseRoute(1, 1, cfg, "handoff"), "implement");
	assert.equal(chooseRoute(1, 2, cfg, "handoff"), "handoff");
	assert.equal(chooseRoute(1, 7, cfg, "handoff"), "handoff");
	assert.equal(chooseRoute(0, 0, cfg, "handoff"), "handoff");
	assert.equal(chooseRoute(1, 0, { ...cfg, max_rounds: 0 }, "handoff"), "handoff");
	assert.equal(chooseRoute(1, 0, { fix: false, max_rounds: 2 }, "end"), "end");
});

test("nits and pre-existing problems aren't open bugs", () => {
	const findings = countVotes([finding("n1"), finding("n2"), finding("n3")], [1, 2].map((verifier) => ({ verifier, votes: new Map((["bug", "nit", "pre_existing"] as const).map((verdict, i) => [`n${i + 1}`, { real: true, verdict, severity: "low" as const, reason: "" }])) })), 2);
	assert.deepEqual(openBugsOf({ id: REVIEW_ID, round: 1 }, findings).map((b) => b.id), ["r1-1"]);
	assert.deepEqual(notesOf(findings).map((n) => n.verdict), ["nit", "pre_existing"]);
	assert.equal(uniqueNotes([...notesOf(findings), ...notesOf(findings)]).length, 1, "the same line is the same problem");
});

test("the fixing stage's reasons go with the bugs it didn't change", () => {
	const fixes = fixAnswers({ fixes: [{ id: "a", changed: false, note: "It is\nintended." }, { id: "b", changed: true, note: "Fixed." }, "odd", { id: "c" }] });
	assert.deepEqual(withReasons([bug("a"), bug("b", { reason: "old" }), bug("c")], fixes).map((b) => b.reason), ["It is intended.", undefined, undefined]);
	assert.equal(fixAnswers({ fixes: "none" }).size, 0);
	assert.equal(fixAnswers(undefined).size, 0);
});

test("the bugs kept in the task state fit a GitHub comment", () => {
	const kept = bugsForState(Array.from({ length: 90 }, (_, i) => bug(`r1-${i}`, { detail: "d".repeat(5000), title: "t".repeat(500) })));
	assert.equal(kept.length, 90);
	assert.ok(JSON.stringify(kept).length < 60_000);
	assert.equal(bugsForState([bug("a")])[0]?.detail, "Anyone can read it.");
});

// ---------- the diff ----------

test("the whole pull request is reviewed first, and again when the last commit is no longer behind the head", () => {
	assert.equal(needsFullDiff(null, () => true), true);
	assert.equal(needsFullDiff("a", () => false), true);
	assert.equal(needsFullDiff("a", () => true), false);
	assert.deepEqual(filesToReview(["mine", "from-main"], ["mine", "other"]), ["mine"]);
});

test("commentable reads the lines a diff shows, even when they look like headers", () => {
	const diff = [
		"diff --git a/a b.ts b/a b.ts", "--- a/a b.ts\t", "+++ b/a b.ts\t", "@@ -1,3 +1,4 @@ x", " one", "-- a/gone", "+++ b/fake.ts", "+@@ -1 +1 @@", " three", "\\ No newline at end of file", "@@ -20 +21 @@", "-x", "+y",
		"diff --git a/gone.ts b/gone.ts", "--- a/gone.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-x",
		"diff --git a/b.ts b/b.ts", "--- /dev/null", "+++ b/b.ts", "@@ -0,0 +1,2 @@", "+1", "+2", "",
	].join("\n");
	assert.deepEqual([...commentable(diff)].map(([f, l]) => [f, [...l]]), [["a b.ts", [1, 2, 3, 4, 21]], ["b.ts", [1, 2]]]);
});

// ---------- the text ----------

const report = (over: Partial<ReviewReport> = {}): ReviewReport => ({ openBugs: [], notes: [], fixed: 0, rounds: 1, head: "abc", incomplete: null, dropped: 0, ...over });

test("bugs on the diff are line comments, and the others go in the summary", () => {
	const on = bug("a", { reason: "It is intended." });
	const off = [bug("b", { line: 99 }), bug("c", { file: "other.ts" }), bug("d", { line: null })];
	const { comments, outside } = splitBugs([on, ...off], new Map([["a.ts", new Set([3])]]));
	assert.deepEqual(comments.map(({ body: _, ...c }) => c), [{ path: "a.ts", line: 3, side: "RIGHT" }]);
	assert.deepEqual(outside.map((b) => b.id), ["b", "c", "d"]);
	assert.equal(lineCommentBody(on), "**Bug · high · security:** Bug a\n\nAnyone can read it.\n\nVerifiers: 3 of 3 agreed. Not changed: It is intended.\n\n<!-- feanor-finding review=6f1c2f0e-3f0b-4c55-9a51-0d6b8a6e2b10 seq=1 -->");
	const body = reviewBody(report({ openBugs: [on, ...off] }), outside, "<!-- m -->");
	assert.match(body, /^## Feanor review\n4 open bugs\nReviewed up to abc, in 1 round\. 0 bugs found and fixed\.\n\n### Bugs outside the diff\n- `a\.ts:99`: Bug b/);
	assert.match(body, /- `a\.ts`: Bug d/);
	assert.doesNotMatch(body, /### Nits|### Pre-existing/);
	assert.ok(body.endsWith("<!-- m -->"));
});

test("a list shows 20 items and counts the rest", () => {
	const notes = Array.from({ length: 23 }, (_, i) => ({ verdict: "nit" as const, file: "a.ts", line: i + 1, title: `Nit ${i}` }));
	const body = reviewBody(report({ notes, fixed: 1, rounds: 2, dropped: 3 }), [], "m");
	assert.match(body, /No open bugs\nReviewed up to abc, in 2 rounds\. 1 bug found and fixed\. 3 findings left out/);
	assert.equal(body.match(/^- `/gm)?.length, MAX_ITEMS);
	assert.match(body, /- and 3 more/);
});

test("an incomplete review says so first, and a message without a posted review lists the bugs", () => {
	const r = report({ incomplete: "it failed twice.", openBugs: [bug("a")] });
	assert.match(reviewBody(r, [], "m"), /^## Feanor review\nNot fully reviewed: it failed twice\.\n/);
	const to = { pr: "PR", problems: [], others: [] };
	assert.match(endMessage(r, { ...to, url: null }), /not fully reviewed[\s\S]*- `a\.ts:3`: Bug a/);
	const posted = endMessage(report({ openBugs: [bug("a")], fixed: 2, rounds: 3 }), { ...to, url: "https://r", others: ["PR2"] });
	assert.equal(posted, "Reviewed PR in 3 rounds: 1 open bug, 2 bugs found and fixed. The review: https://r\n\nNot reviewed: PR2.");
});

test("the marker names the task and the commit, and can't end its own comment", () => {
	assert.equal(reviewMarker("7/https://github.com/o/r/actions/runs/1", "abc"), "<!-- feanor-review task=7/https://github.com/o/r/actions/runs/1 commit=abc -->");
	assert.equal(reviewMarker("7/--> hi", "abc").indexOf("-->"), reviewMarker("7/--> hi", "abc").length - 3);
});
