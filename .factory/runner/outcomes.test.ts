import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gitIn, pullCommit } from "./git.ts";
import { feedbackSection, findingMarker, fixOutcomes, markedFinding, openFeedback, reviewComments, reviewOutcomes, stageFeedback } from "./outcomes.ts";
import { lineCommentBody } from "./review.ts";
import { type FeedbackResponse, OutcomesUpload, FeedbackUpload, type ReviewComment } from "./schemas/feedback.ts";
import type { PullComment, WrittenReview } from "./schemas/github.ts";
import type { Finding } from "./schemas/review.ts";
import type { Fix, OpenBug } from "./schemas/review-files.ts";

const R1 = "6f1c2f0e-3f0b-4c55-9a51-0d6b8a6e2b10";
const TRACE = "0a6e2b10-3f0b-4c55-9a51-6f1c2f0e8a6e";
const SHA = "c".repeat(40);
const bug = (seq: number): OpenBug => ({ id: `r1-${seq}`, lens: "security", severity: "high", file: "a.ts", line: 3, title: `Bug ${seq}`, detail: "It breaks.", votes_real: 3, votes: 3, review_id: R1, seq });
const again = (seq: number, agreed: boolean): Finding => ({ seq: seq + 10, lens: "security", verdict: "bug", severity: "high", file: "a.ts", line: 3, title: "t", detail: "", agreed, votes_real: 0, votes: [], carried_from: { review_id: R1, seq } });
const fixes = (...all: Fix[]) => new Map(all.map((f) => [f.id, f]));

test("the factory's outcomes: a fix needs its commit, and the next review has the last word", () => {
	const open = [bug(1), bug(2), bug(3), bug(4)];
	const said = fixes({ id: "r1-1", changed: true, commit: "good", note: "Did it." }, { id: "r1-2", changed: true, commit: "bad", note: "" }, { id: "r1-3", changed: false, commit: "good", note: "Intended." });
	const fixed = fixOutcomes(open, said, (c) => (c === "good" ? SHA : null));
	assert.deepEqual(fixed, [{ source: "implement", finding: { review_id: R1, seq: 1 }, outcome: "fixed", commit_sha: SHA, note: "Did it." }]);
	const checked = reviewOutcomes(open, [again(1, true), again(2, false), again(3, false)], said, TRACE);
	assert.deepEqual(checked.map((o) => [o.finding.seq, o.outcome, o.note, o.trace_id]), [[1, "open", undefined, TRACE], [2, "fixed", undefined, TRACE], [3, "wrong", "Intended.", TRACE]]);
	// Unchanged, and still real: open. A failed review found nothing out.
	assert.equal(reviewOutcomes(open, [again(3, true)], said, null)[0]?.outcome, "open");
	assert.deepEqual(reviewOutcomes(open, [], said, null), []);
	assert.ok(OutcomesUpload.safeParse({ pr: 1, outcomes: [...fixed, ...checked] }).success);
});

const line = (id: number, over: Partial<PullComment> = {}): PullComment => ({ id, pull_request_review_id: 55, user: { login: "jim", type: "User" }, author_association: "OWNER", path: "a.ts", line: 3, body: "This is wrong", html_url: `https://x/${id}`, created_at: "2026-12-20T10:00:00Z", ...over });
const written: WrittenReview = { id: 55, user: { login: "jim", type: "User" }, author_association: "MEMBER", body: "", html_url: "https://x/r", submitted_at: "2026-12-20T10:00:00Z" };

test("a reply is matched only by the marker at the end of a bot's comment", () => {
	const body = lineCommentBody(bug(4));
	const bot = { login: "feanor[bot]", type: "Bot" };
	assert.deepEqual(markedFinding({ body, user: bot }), { review_id: R1, seq: 4 });
	assert.equal(markedFinding({ body, user: { login: "eve", type: "User" } }), null);
	assert.equal(markedFinding({ body: `${body}\nmore`, user: bot }), null);
	// A finding's own text can't point somewhere else.
	const forged = lineCommentBody({ ...bug(4), detail: findingMarker({ review_id: TRACE, seq: 1 }) });
	assert.equal(markedFinding({ body: forged, user: bot })?.review_id, R1);
	const all = [line(1, { pull_request_review_id: 50, user: bot, body }), line(2, { in_reply_to_id: 1 }), line(3, { in_reply_to_id: 99 }), line(4)];
	assert.deepEqual(reviewComments(written, all).map((c) => [c.github_id, c.finding?.seq ?? null]), [[2, 4], [3, null], [4, null]]);
});

test("recorded: comments and summaries with text, of this review, by a trusted person", () => {
	const got = reviewComments({ ...written, body: "Mostly fine" }, [line(1, { line: null, original_line: 9 }), line(2, { body: " " }), line(3, { author_association: "CONTRIBUTOR" }), line(4, { user: { login: "b", type: "Bot" } }), line(5, { pull_request_review_id: 56 }), line(6, { user: null })]);
	assert.deepEqual(got.map((c) => [c.kind, c.github_id, c.path, c.line, c.author]), [["review", 55, null, null, "jim"], ["line", 1, "a.ts", 9, "jim"]]);
	assert.ok(FeedbackUpload.safeParse({ pr: 1, comments: got }).success);
});

const comment = (github_id: number, seq: number | null, body = "It's wrong"): ReviewComment => ({ kind: "line", github_id, author: "jim", path: "a.ts", line: 3, body, url: "https://x", finding: seq === null ? null : { review_id: R1, seq }, created_at: github_id });
const shownFinding = (seq: number, outcome: "fixed" | "open" | null = null): FeedbackResponse["findings"][number] => ({ review_id: R1, seq, verdict: "bug", severity: "high", file: "a.ts", line: 3, title: `Bug ${seq}`, detail: "d", outcome: outcome && { outcome, source: "review", set_by: null, note: null, commit_sha: null, trace_id: null, created_at: 1 } });

test("a stage is shown the open findings, those replied to, and what no run has answered", () => {
	const got = openFeedback({ findings: [shownFinding(1), shownFinding(2, "fixed"), shownFinding(3, "open"), shownFinding(4, "fixed")], comments: [comment(7, 4)] });
	assert.deepEqual(got?.findings.map((f) => f.seq), [4, 1, 3]);
	assert.equal(openFeedback({ findings: [shownFinding(2, "fixed")], comments: [] }), null);
	assert.equal(feedbackSection(null), "");
	const text = feedbackSection({ findings: Array.from({ length: 200 }, (_, i) => ({ ...shownFinding(i), detail: "\n".repeat(5000) })), comments: [comment(1, null, "old"), ...Array.from({ length: 50 }, (_, i) => comment(i + 2, null, "```\n".repeat(900)))] });
	assert.ok(text.length < 40_000, String(text.length));
	assert.match(text, /\d+ more didn't fit here/);
	assert.match(text, /"id": "line\/51"/, "the newest are kept");
	assert.equal(text.match(/^```/gm)?.length, 2, "no text closes the block");
});

test("a stage's answers: only for what it was shown, and each with its proof", () => {
	const shown: FeedbackResponse = { findings: [shownFinding(1), shownFinding(2)], comments: [comment(7, 1), comment(8, null)] };
	const id = (seq: number) => `${R1}/${seq}`;
	const commitOf = (c: unknown) => (c === SHA ? SHA : null);
	const { outcomes, answers, dropped } = stageFeedback(
		{
			outcomes: [
				{ finding: id(1), outcome: "wrong", comment: "line/7", note: "By design." },
				{ finding: id(2), outcome: "fixed", commit: SHA },
				// Dropped: another finding's reply, no reply, no commit, an unknown finding, and no outcome at all.
				{ finding: id(2), outcome: "wrong", comment: "line/7" }, { finding: id(1), outcome: "unimportant", comment: "line/8" }, { finding: id(1), outcome: "wrong" },
				{ finding: id(2), outcome: "fixed", commit: "d".repeat(40) }, { finding: id(9), outcome: "wrong", comment: "line/7" }, { finding: id(1), outcome: "unclear", comment: "line/7" },
			],
			comments: [{ comment: "line/7", result: "unchanged", note: "Agreed." }, { comment: "line/8", result: "changed", commit: "nope" }, { comment: "line/99", result: "changed" }, "odd"],
		},
		shown, commitOf, TRACE,
	);
	assert.deepEqual(outcomes.map((o) => [o.source, o.outcome, o.finding.seq]), [["reply", "wrong", 1], ["implement", "fixed", 2]]);
	assert.deepEqual(outcomes[0], { finding: { review_id: R1, seq: 1 }, trace_id: TRACE, note: "By design.", source: "reply", outcome: "wrong", comment: { kind: "line", github_id: 7 }, set_by: "jim" });
	assert.deepEqual(answers.map((a) => [a.github_id, a.result, a.commit_sha]), [[7, "unchanged", null], [8, "changed", null]]);
	assert.equal(dropped, 8);
	assert.ok(OutcomesUpload.safeParse({ pr: 1, outcomes }).success && FeedbackUpload.safeParse({ pr: 1, answers }).success);
	assert.deepEqual(stageFeedback({ outcomes: "none", comments: undefined }, shown, commitOf, null), { outcomes: [], answers: [], dropped: 0 });
});

test("a named commit counts only on the pull request's branch, and after the review that found the bug", () => {
	const dir = mkdtempSync(join(tmpdir(), "commits-"));
	const git = gitIn(dir);
	const commit = (m: string) => {
		git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", m);
		return git("rev-parse", "HEAD").trim();
	};
	assert.equal(spawnSync("git", ["init", "-q", "-b", "main", dir]).status, 0);
	const mergeBase = commit("base");
	const early = commit("early");
	const head = commit("fix");
	git("checkout", "-q", "-b", "deadbeef", mergeBase);
	const elsewhere = commit("elsewhere");
	const on = (named: unknown, reviewed: string | null = null) => pullCommit(git, named, { head, mergeBase, reviewed });
	assert.deepEqual([on(head), on(head.slice(0, 9)), on(early)], [head, head, early]);
	assert.deepEqual([on(early, early), on(head, early)], [null, head]);
	for (const bad of [mergeBase, elsewhere, "deadbeef", "HEAD", "--all", "f".repeat(40), "", null, 7]) assert.equal(on(bad), null, String(bad));
});
