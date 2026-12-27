// Seeded reviews (specs/review-measures.md), stored through the relay's own data functions, as the
// runner and the cron would. Feanor's #10 has a finding with every outcome and comments on them, #2's
// merged with one left open and its trace expired, #15's had nothing to find, and #6's was closed
// without merging. Older merged pull requests fill the Reviews page for two presets and for reviews
// from before the preset was stored. Marky has no reviews.
import { systemAccess } from "../../.factory/relay/src/data/access.ts";
import { saveConsoleOutcome, saveOutcomes } from "../../.factory/relay/src/data/outcomes.ts";
import { endPull, saveCommitsRead } from "../../.factory/relay/src/data/pull-requests.ts";
import { saveFeedback } from "../../.factory/relay/src/data/review-comments.ts";
import { saveReview } from "../../.factory/relay/src/data/reviews.ts";
import type { FakeD1 } from "../../.factory/relay/src/testing.ts";
import type { FindingRef, NewOutcome } from "../../.factory/runner/schemas/feedback.ts";
import type { Finding, ReviewOutcome, Verdict } from "../../.factory/runner/schemas/review.ts";
import { stepTraceIds } from "./traces.ts";
import type { SeedFinding, SeedPull } from "./types/fixtures.ts";

const REPO = "Jopgood/feanor";
const ACCESS = systemAccess("fixtures");
const MIN = 60_000;
const DAY = 1440 * MIN;

let made = 0;
const uuid = (): string => `00000000-0000-4000-9000-${String(++made).padStart(12, "0")}`;
const sha = (n: number): string => (0x5eed_0000 + n).toString(16).padStart(8, "0").repeat(5);

function finding(seq: number, f: SeedFinding): Finding {
	const agreed = f.agreed ?? true;
	const verdict: Verdict = f.verdict ?? "bug";
	const vote = { real: agreed, verdict, severity: f.severity ?? "medium", reason: agreed ? "I reproduced it." : "The code can't get here." };
	return {
		seq, lens: f.lens ?? "regressions", verdict, severity: f.severity ?? "medium", file: f.file ?? "src/notes.ts", line: f.line ?? null, title: f.title, detail: f.detail ?? "",
		agreed, votes_real: agreed ? 3 : 0, votes: [1, 2, 3].map((verifier) => ({ verifier, ...vote })), carried_from: f.from ?? null,
	};
}

/** Stores a review and gives its ID. */
async function review(
	db: FakeD1,
	r: { issue: number; pr: number; round: number; outcome: ReviewOutcome; preset?: string | null; trace?: string | null; run?: number },
	findings: SeedFinding[],
	at: number,
): Promise<string> {
	const id = uuid();
	const { trace, preset = "pipeline", run = 1000 + r.pr, ...rest } = r;
	const stored = { ...rest, id, preset, trace_id: trace ?? null, run_url: `https://github.com/${REPO}/actions/runs/${run}`, base_sha: sha(r.pr), head_sha: sha(r.pr + r.round), full_diff: r.round === 1 };
	if (!(await saveReview(ACCESS, db, REPO, { review: stored, findings: findings.map((f, i) => finding(i + 1, f)) }, at))) throw new Error(`fixture review of #${r.pr} is there twice`);
	return id;
}

const merged = (db: FakeD1, pr: number, at: number) => endPull(ACCESS, db, REPO, pr, { state: "merged", merged_at: at, merge_sha: sha(pr + 500) });

/** #10: its pull request #12 is open, after two rounds and a person's review. */
async function everyOutcome(db: FakeD1, now: number): Promise<void> {
	const task = { issue: 10, pr: 12, run: 1002 };
	const at = (min: number) => now - min * MIN;
	const trace = stepTraceIds["1002 review"] ?? null;
	const one = await review(db, { ...task, round: 1, outcome: "fix", trace }, [
		{ title: "A deleted thread keeps showing its old comments", severity: "high", file: "src/Thread.tsx", line: 31, detail: "`useThread` keeps the last answer when the API says 404, so a deleted thread still shows its comments.\n\nTo see it: open a note, delete its thread in another tab, and focus the first tab." },
		{ title: "The error state hides the Retry button on a private thread", file: "src/ErrorState.tsx", line: 18, lens: "intent", detail: "A 403 renders the error without its action, though the request says every error can be retried." },
		{ title: "Two requests are sent when a note opens", severity: "low", file: "src/hooks/use-thread.ts", line: 9, detail: "The effect runs twice, as `note` is a new object on each render." },
		{ title: "Switching notes quickly shows the wrong thread", severity: "high", file: "src/hooks/use-thread.ts", line: 22, detail: "The first request isn't cancelled, so the slower answer wins." },
		{ title: "`threadErr` could be named like the other errors", verdict: "nit", severity: "low", lens: "rules", file: "src/NoteView.tsx", line: 14, detail: "The rest of the file says `error`." },
		{ title: "The inbox hides a thread that failed to load", verdict: "pre_existing", file: "src/Inbox.tsx", line: 77, detail: "It was like this before the change." },
		{ title: "The note could be null here", agreed: false, file: "src/NoteView.tsx", line: 12 },
	], at(1436));
	const ref = (seq: number): FindingRef => ({ review_id: one, seq });
	const fix = (seq: number, note: string): NewOutcome => ({ source: "implement", finding: ref(seq), outcome: "fixed", commit_sha: sha(90), note });
	await saveOutcomes(ACCESS, db, REPO, { pr: 12, outcomes: [fix(1, "The hook clears its data on a 404."), fix(4, "The hook cancels the request when the note changes.")] }, at(1434));
	const again = (seq: number, title: string, agreed: boolean): SeedFinding => ({ title, agreed, from: ref(seq) });
	await review(db, { ...task, round: 2, outcome: "done", trace }, [
		again(1, "A deleted thread keeps showing its old comments", false),
		again(2, "The error state hides the Retry button on a private thread", true),
		again(3, "Two requests are sent when a note opens", true),
		again(4, "Switching notes quickly shows the wrong thread", true),
	], at(1432));
	await saveOutcomes(ACCESS, db, REPO, { pr: 12, outcomes: [
		{ source: "review", finding: ref(1), outcome: "fixed", trace_id: trace },
		{ source: "review", finding: ref(4), outcome: "open", trace_id: trace },
	] }, at(1432));
	const url = `https://github.com/${REPO}/pull/12`;
	await saveFeedback(ACCESS, db, REPO, {
		pr: 12, issue: 10,
		comments: [
			{ kind: "review", github_id: 31, author: "james", path: null, line: null, body: "Two things to fix.", url: `${url}#pullrequestreview-31`, finding: null, created_at: at(48) },
			{ kind: "line", github_id: 41, author: "james", path: "src/ErrorState.tsx", line: 18, body: "This is wrong: a private thread **can't** be retried, so there is no button on purpose.", url: `${url}#discussion_r41`, finding: ref(2), created_at: at(50) },
			{ kind: "line", github_id: 42, author: "james", path: "src/NoteView.tsx", line: 15, body: "Use the shared `ErrorState` here too.", url: `${url}#discussion_r42`, finding: null, created_at: at(49) },
		],
		answers: [
			{ kind: "line", github_id: 41, result: "unchanged", note: "You said the button is left out on purpose, so nothing changed.", trace_id: stepTraceIds["1002 handoff"] },
			{ kind: "line", github_id: 42, result: "changed", note: "The note view uses `ErrorState` now.", commit_sha: sha(91), trace_id: stepTraceIds["1002 implement"] },
		],
	});
	await saveOutcomes(ACCESS, db, REPO, { pr: 12, outcomes: [{ source: "reply", finding: ref(2), outcome: "wrong", comment: { kind: "line", github_id: 41 }, set_by: "james", note: "A private thread can't be retried.", trace_id: stepTraceIds["1002 handoff"] }] }, at(40));
	await saveConsoleOutcome(ACCESS, db, REPO, 12, ref(3), { outcome: "unimportant", note: "Only in development, where React runs effects twice.", by: "ada" }, at(30));
}

/** #2, merged and with its trace expired, #15, with nothing found, and #6, closed. */
async function ended(db: FakeD1, now: number): Promise<void> {
	const trace = stepTraceIds["201 triage"] ?? null; // expired, as the review's own would be
	const old = now - 40 * DAY;
	const one = await review(db, { issue: 2, pr: 13, round: 1, outcome: "done", trace }, [
		{ title: "The copied path keeps a trailing slash", severity: "low", file: "src/FolderMenu.tsx", line: 40, detail: "Pasting it into a terminal works, so it only looks wrong." },
		{ title: "Copying fails without a message when the clipboard is blocked", file: "src/FolderMenu.tsx", line: 44, detail: "`writeText` rejects, and nothing catches it." },
	], old);
	await saveOutcomes(ACCESS, db, REPO, { pr: 13, outcomes: [{ source: "implement", finding: { review_id: one, seq: 2 }, outcome: "fixed", commit_sha: sha(92), note: "A failed copy shows a toast.", trace_id: trace }] }, old + 60 * MIN);
	await merged(db, 13, now - 39 * DAY);

	await review(db, { issue: 15, pr: 20, round: 1, outcome: "done" }, [], now - 150 * MIN);
	await merged(db, 20, now - 120 * MIN);

	await review(db, { issue: 6, pr: 18, round: 1, outcome: "done" }, [{ title: "The setting isn't read on the first load", file: "src/settings.ts", line: 27, detail: "The default is used until the page is opened again." }], now - 5 * DAY);
	await endPull(ACCESS, db, REPO, 18, { state: "closed", merged_at: null, merge_sha: null });
}

const bug = (outcome?: SeedFinding["outcome"]): SeedFinding => ({ title: "A seeded bug", outcome });
const nit = (outcome?: SeedFinding["outcome"]): SeedFinding => ({ title: "A seeded nit", verdict: "nit", severity: "low", outcome });
const before = (outcome?: SeedFinding["outcome"]): SeedFinding => ({ title: "A seeded problem from before", verdict: "pre_existing", outcome });

/** Merged pull requests of tasks too old for the console's list: `rounds` are the bugs open after each review, or null for one that failed. */
const OLDER: SeedPull[] = [
	{ pr: 61, days: 3, preset: "pipeline", found: [bug("fixed"), bug("fixed"), nit("fixed")], rounds: [2, 0] },
	{ pr: 60, days: 6, preset: "pipeline", found: [bug("fixed"), bug("wrong"), nit(), before()], rounds: [2, 1, 0] },
	{ pr: 59, days: 9, preset: "pipeline", found: [bug("unimportant"), nit("unimportant")], rounds: [1, 1, 1] },
	{ pr: 58, days: 14, preset: "pipeline", found: [bug("fixed"), before("fixed")], rounds: [1, 0], reverted: true },
	{ pr: 57, days: 20, preset: "pipeline", found: [], rounds: [null] },
	{ pr: 56, days: 5, preset: "bare", found: [bug("fixed"), bug()], rounds: [2, 1] },
	{ pr: 55, days: 17, preset: "bare", found: [nit()], rounds: [0] },
	{ pr: 54, days: 50, preset: "pipeline", found: [bug("fixed"), bug("wrong"), bug()], rounds: [3, 1] },
	{ pr: 53, days: 70, preset: "bare", found: [bug("fixed")], rounds: [1, 0] },
	{ pr: 52, days: 130, preset: null, found: [bug(), bug("fixed"), nit()], rounds: [2] },
	{ pr: 51, days: 160, preset: null, found: [], rounds: [null] },
];

async function older(db: FakeD1, now: number): Promise<void> {
	for (const p of OLDER) {
		const end = now - p.days * DAY;
		let first = "";
		for (const [i, open] of p.rounds.entries()) {
			const last = i === p.rounds.length - 1;
			// The first review reports everything; a later one checks the bugs again, the first `open` of them still real.
			const bugs = p.found.filter((f) => (f.verdict ?? "bug") === "bug");
			const found = open === null ? [] : i === 0 ? p.found : bugs.map((b, n): SeedFinding => ({ ...b, agreed: n < open, from: { review_id: first, seq: p.found.indexOf(b) + 1 } }));
			const id = await review(db, { issue: 100 + p.pr, pr: p.pr, round: i + 1, outcome: open === null ? "failed" : last ? "done" : "fix", preset: p.preset }, found, end - (p.rounds.length - i) * 30 * MIN);
			if (i === 0) first = id;
		}
		for (const [i, f] of p.found.entries()) if (f.outcome) await saveConsoleOutcome(ACCESS, db, REPO, p.pr, { review_id: first, seq: i + 1 }, { outcome: f.outcome, note: null, by: "james" }, end);
		await merged(db, p.pr, end);
		if (p.reverted) await saveCommitsRead(ACCESS, db, REPO, [p.pr], [{ pr: p.pr, sha: sha(p.pr + 900), at: end + DAY }], end + DAY);
	}
}

export async function seedReviews(db: FakeD1, now: number = Date.now()): Promise<void> {
	await everyOutcome(db, now);
	await ended(db, now);
	await older(db, now);
}
