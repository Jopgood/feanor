// The review stage's decisions (specs/review-stage.md), all pure: which diff to review, what the
// verifiers' votes add up to, how many rounds were used, where the task goes, and the text of the
// GitHub review. review-run.ts does the I/O around them.
import { parseOrNull } from "./schemas/parse.ts";
import { type Finding, MAX_DETAIL, MAX_TITLE, type Severity, type StoredReview, type Verdict } from "./schemas/review.ts";
import { Fix, type MergedFinding, type MergedFindings, type OpenBug, ReviewOutputs } from "./schemas/review-files.ts";
import type { ReviewConfig } from "./schemas/blueprint.ts";
import type { StageOutputs } from "./schemas/state.ts";
import { findingMarker } from "./outcomes.ts";
import { runEntries } from "./state.ts";
import type { FixAnswers, LineComment, Note, ReviewReport, RoundInput, VoteSet } from "./types/review.ts";

/** The most new findings one review takes. */
export const MAX_NEW = 30;
/** The most items one list in the posted review shows. */
export const MAX_ITEMS = 20;

const SEVERITIES: readonly Severity[] = ["low", "medium", "high"];
const rank = (s: Severity): number => SEVERITIES.indexOf(s);
/** Most severe first. */
const bySeverity = (a: { severity: Severity }, b: { severity: Severity }): number => rank(b.severity) - rank(a.severity);

// ---------- the diff ----------

/** The whole pull request is reviewed the first time, and when the last reviewed commit isn't behind the head any more. */
export const needsFullDiff = (last: string | null, isAncestor: (sha: string) => boolean): boolean => last === null || !isAncestor(last);

/** The files a later review covers: changed since the last one, and still changed by the pull request. */
export const filesToReview = (since: readonly string[], pull: readonly string[]): string[] => {
	const changed = new Set(pull);
	return since.filter((f) => changed.has(f));
};

/** The lines of each file GitHub takes a comment on: those a unified diff shows on its new side. */
export function commentable(diff: string): Map<string, Set<number>> {
	const out = new Map<string, Set<number>>();
	let lines: Set<number> | null = null;
	let oldLeft = 0;
	let newLeft = 0;
	let at = 0;
	for (const l of diff.split("\n")) {
		// Counted rather than guessed from the text: a changed line can itself look like a header.
		if (oldLeft > 0 || newLeft > 0) {
			if (l.startsWith("\\")) continue;
			if (l.startsWith("-")) oldLeft--;
			else {
				lines?.add(at++);
				newLeft--;
				if (!l.startsWith("+")) oldLeft--;
			}
			continue;
		}
		if (l.startsWith("diff --git ")) lines = null;
		// Git ends a name that holds a space with a tab, and quotes unusual ones, which are left out.
		const file = /^\+\+\+ b\/(.+?)\t?$/.exec(l)?.[1];
		if (file) {
			lines = new Set();
			out.set(file, lines);
		}
		const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
		if (hunk) {
			oldLeft = Number(hunk[1] ?? 1);
			at = Number(hunk[2]);
			newLeft = Number(hunk[3] ?? 1);
		}
	}
	return out;
}

// ---------- votes ----------

/** The most common severity; a tie takes the lower. */
export function commonSeverity(all: readonly Severity[]): Severity | null {
	const counts = SEVERITIES.map((s) => all.filter((x) => x === s).length);
	const most = Math.max(...counts);
	return most ? (SEVERITIES[counts.indexOf(most)] ?? null) : null;
}

/** How many verifiers voted on every one of `ids`. */
export const completeVoters = (ids: readonly string[], sets: readonly VoteSet[]): number => sets.filter((s) => ids.every((id) => s.votes.has(id))).length;

/** The new findings a review takes, most severe first, and how many it leaves out. The open bugs all stay. */
export function takeFindings({ findings, dropped }: MergedFindings, open: readonly OpenBug[]): { findings: MergedFinding[]; dropped: number } {
	const ids = new Set(open.map((b) => b.id));
	const fresh = findings.filter((f) => !ids.has(f.id)).sort(bySeverity);
	return { findings: [...findings.filter((f) => ids.has(f.id)), ...fresh.slice(0, MAX_NEW)], dropped: dropped + Math.max(0, fresh.length - MAX_NEW) };
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * What the votes make of each finding, as it is stored. A finding is kept when a quorum says it is
 * real. It is a `bug`, or else `pre_existing`, only when a quorum says that too, and otherwise a `nit`.
 * An open bug that is still real stays a bug. A rejected finding keeps its finder's verdict and severity.
 */
export function countVotes(findings: readonly MergedFinding[], sets: readonly VoteSet[], quorum: number, open: readonly OpenBug[] = []): Finding[] {
	return findings.map((f, i): Finding => {
		const carried = open.find((b) => b.id === f.id);
		const votes = sets.flatMap(({ verifier, votes }) => {
			const v = votes.get(f.id);
			return v ? [{ verifier, real: v.real, verdict: v.verdict ?? f.verdict, severity: v.severity ?? f.severity, reason: clip(v.reason, MAX_DETAIL) }] : [];
		});
		const real = votes.filter((v) => v.real);
		const agreed = real.length >= quorum;
		const has = (verdict: Verdict) => real.filter((v) => v.verdict === verdict).length >= quorum;
		const verdict: Verdict = !agreed ? (carried ? "bug" : f.verdict) : carried || has("bug") ? "bug" : has("pre_existing") ? "pre_existing" : "nit";
		// A nit can come from a split, with no vote for `nit` itself: then every real vote counts.
		const same = real.filter((v) => v.verdict === verdict);
		const severity = agreed ? commonSeverity((same.length ? same : real).map((v) => v.severity)) : null;
		return {
			seq: i + 1,
			lens: clip(carried?.lens ?? f.lens, 100),
			verdict,
			severity: severity ?? carried?.severity ?? f.severity,
			file: clip(f.file, 1000),
			line: f.line,
			// An open bug keeps the words it was first confirmed with.
			title: clip(oneLine(carried?.title ?? f.title) || "Untitled", MAX_TITLE),
			detail: clip(carried?.detail ?? f.detail, MAX_DETAIL),
			agreed,
			votes_real: real.length,
			votes,
			carried_from: carried ? { review_id: carried.review_id, seq: carried.seq } : null,
		};
	});
}

/** The confirmed bugs in a review's findings, most severe first. `open` are the bugs it checked again. */
export function openBugsOf(review: Pick<StoredReview, "id" | "round">, findings: readonly Finding[], open: readonly OpenBug[] = []): OpenBug[] {
	return findings
		.filter((f) => f.agreed && f.verdict === "bug")
		.map((f): OpenBug => {
			const before = open.find((b) => b.review_id === f.carried_from?.review_id && b.seq === f.carried_from.seq);
			return {
				id: before?.id ?? `r${review.round}-${f.seq}`,
				lens: f.lens,
				severity: f.severity,
				file: f.file,
				line: f.line,
				title: f.title,
				detail: f.detail,
				votes_real: f.votes_real,
				votes: f.votes.length,
				...(before?.reason && { reason: before.reason }),
				review_id: review.id,
				seq: f.seq,
			};
		})
		.sort(bySeverity);
}

/** How many bugs a task's stored reviews found fixed: those checked again that no quorum still found real. */
export const fixedIn = (reviews: readonly Pick<StoredReview, "findings">[]): number => reviews.flatMap((r) => r.findings).filter((f) => f.carried_from && !f.agreed).length;

/** The nits and pre-existing problems in a review's findings. */
export const notesOf = (findings: readonly Finding[]): Note[] =>
	findings.flatMap((f) => (f.agreed && f.verdict !== "bug" ? [{ verdict: f.verdict, file: f.file, line: f.line, title: f.title }] : []));

/** `notes` without repeats: a later review can report the same problem on another line, or in other words. */
export function uniqueNotes(notes: readonly Note[]): Note[] {
	const seen = new Set<string>();
	return notes.filter((n) => {
		const keys = [`${n.file}\n${n.title.toLowerCase()}`, ...(n.line === null ? [] : [`${n.file}\n${n.line}`])];
		const known = keys.some((k) => seen.has(k));
		for (const k of keys) seen.add(k);
		return !known;
	});
}

// ---------- rounds and the route ----------

/** How many times the task went from its review to its fixing stage. */
export function fixRuns({ runs, review, fix }: Omit<RoundInput, "stored">): number {
	const stages = runEntries({ runs }).map((r) => r.stage);
	return stages.filter((s, i) => s === fix && stages[i - 1] === review).length;
}

/** The fix rounds used: the higher of the stored count and the task state's, so a failed write never allows one more. */
export const roundsUsed = (input: RoundInput): number => Math.max(input.stored.filter((r) => r.outcome === "fix").length, fixRuns(input));

/** Where a finished review goes. The runner decides it, and never reads the run's own `next`. */
export const chooseRoute = (open: number, used: number, { fix, max_rounds }: Pick<ReviewConfig, "fix" | "max_rounds">, end: string): string =>
	open > 0 && fix !== false && used < max_rounds ? fix : end;

/** The review's outputs in the task state, or null when it hasn't run or they don't parse. */
export const reviewOutputs = (outputs: StageOutputs | undefined): ReviewOutputs | null => (outputs ? parseOrNull(ReviewOutputs, outputs, "review outputs") : null);

/** The fixing stage's answers in its outputs. One that doesn't parse is left out. */
export const fixAnswers = (outputs: StageOutputs | undefined): FixAnswers =>
	new Map((Array.isArray(outputs?.fixes) ? outputs.fixes : []).flatMap((f: unknown) => {
		const r = Fix.safeParse(f);
		return r.success ? [[r.data.id, r.data] as const] : [];
	}));

/** `bugs` with the fixing stage's reason for each one it didn't change. */
export const withReasons = (bugs: readonly OpenBug[], fixes: FixAnswers): OpenBug[] =>
	bugs.map(({ reason: _, ...b }) => {
		const f = fixes.get(b.id);
		const reason = f && !f.changed ? clip(oneLine(f.note), 1000) : "";
		return reason ? { ...b, reason } : b;
	});

/** The open bugs as the task state keeps them: it is one GitHub comment, so long details are cut. D1 has them whole. */
export function bugsForState(bugs: readonly OpenBug[]): OpenBug[] {
	const max = Math.max(200, Math.min(2000, Math.floor(16_000 / Math.max(1, bugs.length))));
	return bugs.map((b) => ({ ...b, title: clip(b.title, 200), detail: clip(b.detail, max) }));
}

// ---------- the text ----------

export const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

const place = (f: { file: string; line: number | null }): string => `\`${f.file}${f.line === null ? "" : `:${f.line}`}\``;

const reasonOf = (b: OpenBug): string => (b.reason ? ` Not changed: ${b.reason}` : "");

/** One open bug's line comment. The marker says which finding a reply to it is about. */
export const lineCommentBody = (b: OpenBug): string => `**Bug · ${b.severity} · ${b.lens}:** ${b.title}\n\n${b.detail.trim()}\n\nVerifiers: ${b.votes_real} of ${b.votes} agreed.${reasonOf(b)}\n\n${findingMarker(b)}`;

/** The open bugs as a list, for the summary and for a message. */
export const bugList = (bugs: readonly OpenBug[]): string => list(bugs.map((b) => `- ${place(b)}: ${b.title} (${b.severity}, ${b.lens})${reasonOf(b)}`));

function list(items: readonly string[]): string {
	const more = items.length - MAX_ITEMS;
	return [...items.slice(0, MAX_ITEMS), ...(more > 0 ? [`- and ${more} more`] : [])].join("\n");
}

/** The open bugs as line comments where the diff allows one, and the rest for the summary. */
export function splitBugs(bugs: readonly OpenBug[], lines: ReadonlyMap<string, ReadonlySet<number>>): { comments: LineComment[]; outside: OpenBug[] } {
	const comments: LineComment[] = [];
	const outside: OpenBug[] = [];
	for (const b of bugs) {
		if (b.line !== null && lines.get(b.file)?.has(b.line)) comments.push({ path: b.file, line: b.line, side: "RIGHT", body: lineCommentBody(b) });
		else outside.push(b);
	}
	return { comments, outside };
}

/** The hidden marker that stops a resumed job posting the same review twice. */
export const reviewMarker = (task: string, commit: string): string => `<!-- feanor-review task=${task.replace(/[^\w./:#-]+|--+/g, "_")} commit=${commit} -->`;

const headline = (r: Pick<ReviewReport, "openBugs" | "incomplete">): string =>
	r.incomplete ? `Not fully reviewed: ${r.incomplete}` : r.openBugs.length ? plural(r.openBugs.length, "open bug") : "No open bugs";

/** The posted review's summary. `outside` are the open bugs that got no line comment. */
export function reviewBody(r: ReviewReport, outside: readonly OpenBug[], marker: string): string {
	const facts = [
		...(r.head ? [`Reviewed up to ${r.head}, in ${plural(r.rounds, "round")}.`] : []),
		`${plural(r.fixed, "bug")} found and fixed.`,
		...(r.incomplete && r.openBugs.length ? [`${plural(r.openBugs.length, "bug")} still open from earlier rounds.`] : []),
		...(r.dropped ? [`${plural(r.dropped, "finding")} left out, over the limit of ${MAX_NEW} for one review.`] : []),
	];
	const notes = (verdict: Note["verdict"]) => list(r.notes.filter((n) => n.verdict === verdict).map((n) => `- ${place(n)}: ${n.title}`));
	const section = (title: string, items: string) => (items ? [`### ${title}\n${items}`] : []);
	return [
		`## Feanor review\n${headline(r)}\n${facts.join(" ")}`,
		...section("Bugs outside the diff", bugList(outside)),
		...section("Nits", notes("nit")),
		...section("Pre-existing problems", notes("pre_existing")),
		marker,
	].join("\n\n");
}

/** The stage's message when the rounds end. */
export function endMessage(r: ReviewReport, { pr, url, problems, others }: { pr: string; url: string | null; problems: readonly string[]; others: readonly string[] }): string {
	const result = r.incomplete
		? `${pr} is not fully reviewed: ${r.incomplete}${r.openBugs.length ? ` ${plural(r.openBugs.length, "bug")} from earlier rounds still open.` : ""}`
		: `Reviewed ${pr} in ${plural(r.rounds, "round")}: ${r.openBugs.length ? plural(r.openBugs.length, "open bug") : "no open bugs"}, ${plural(r.fixed, "bug")} found and fixed.`;
	return [
		`${result}${url ? ` The review: ${url}` : ""}`,
		...problems,
		// Without a posted review, this message is the only place the bugs are.
		...(url || !r.openBugs.length ? [] : [`Open bugs:\n\n${bugList(r.openBugs)}`]),
		...(others.length ? [`Not reviewed: ${others.join(", ")}.`] : []),
	].join("\n\n");
}
