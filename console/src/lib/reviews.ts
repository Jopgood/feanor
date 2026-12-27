// How reviews read in the console (specs/review-measures.md, behaviors 4–8 and 15–16): the measures'
// rows, a finding's outcome, and who or what set it.
import type { Finding, Outcome, OutcomeSet, OutcomeShares, PresetMeasures, Rate, ReviewedPull } from "../data/reviews.ts";

type Tone = "green" | "amber" | "red" | "grey";

export const OUTCOME: Record<Outcome, { label: string; tone: Tone }> = {
	fixed: { label: "Fixed", tone: "green" },
	wrong: { label: "Wrong", tone: "red" },
	unimportant: { label: "Didn't matter", tone: "grey" },
	open: { label: "Open", tone: "amber" },
};

export const VERDICT: Record<Finding["verdict"], { label: string; tone: Tone }> = {
	bug: { label: "Bug", tone: "red" },
	nit: { label: "Nit", tone: "grey" },
	pre_existing: { label: "Pre-existing", tone: "grey" },
};

/** How a finding reads, once its pull request ended too (behavior 8). */
export function outcomeLabel(outcome: Outcome | null, pull: ReviewedPull["state"]): { label: string; tone: Tone } {
	if (pull === "closed") return { label: "Closed without merging", tone: "grey" };
	if (pull === "merged" && (outcome ?? "open") === "open") return { label: "Left open at merge", tone: "amber" };
	return OUTCOME[outcome ?? "open"];
}

/** Who or what set an outcome. */
export function setBy({ source, set_by }: Pick<OutcomeSet, "source" | "set_by">): string {
	if (source === "review") return "by a later review";
	if (source === "implement") return "by the stage that fixed it";
	return `by ${set_by ?? "someone"} ${source === "reply" ? "in a reply" : "in the console"}`;
}

/** A measure's cell: the figure, and what it is of. */
export interface Cell {
	value: string;
	detail: string | null;
}

const NO_DATA: Cell = { value: "No data", detail: null };

/** "38%" and "3 of 8", or "No data" when there is nothing to divide by. */
export const rateCell = ({ count, of }: Rate): Cell => (of === 0 ? NO_DATA : { value: `${Math.round((count / of) * 100)}%`, detail: `${count} of ${of}` });

/** The median rounds, and how many pull requests never passed. */
export function roundsCell({ median, passed, never }: PresetMeasures["rounds"]): Cell {
	if (passed + never === 0) return NO_DATA;
	return { value: median === null ? "None passed" : String(median), detail: `${never} of ${passed + never} never passed` };
}

/** One row of a measures table: what it is, and its cell for a preset. */
export interface MeasureRow {
	name: string;
	about: string;
	cell: (m: PresetMeasures) => Cell;
}

const share = (of: (m: PresetMeasures) => OutcomeShares, outcome: Outcome) => (m: PresetMeasures) => rateCell({ count: of(m)[outcome], of: of(m).total });

const bugs = (m: PresetMeasures) => m.bugs;

export const BUG_ROWS: MeasureRow[] = [
	{ name: "Action rate", about: "Confirmed bugs that were fixed", cell: share(bugs, "fixed") },
	{ name: "Wrong-finding rate", about: "Confirmed bugs marked wrong", cell: share(bugs, "wrong") },
	{ name: "Didn't matter", about: "Confirmed bugs that were real, but not worth fixing", cell: share(bugs, "unimportant") },
	{ name: "Left open", about: "Confirmed bugs still open at merge", cell: share(bugs, "open") },
	{ name: "Rounds to pass", about: "Median number of reviews until one had no open bugs", cell: (m) => roundsCell(m.rounds) },
	{ name: "Passed in one round", about: "First completed review had no open bugs", cell: (m) => rateCell(m.passedFirst) },
	{ name: "Reverted after merge", about: "Reviewed pull requests reverted within 90 days", cell: (m) => rateCell(m.reverted) },
	{ name: "Not fully reviewed", about: "Pull requests where no review completed", cell: (m) => rateCell(m.notFullyReviewed) },
];

const outcomeRows = (of: (m: PresetMeasures) => OutcomeShares): MeasureRow[] => [
	{ name: "Fixed", about: "", cell: share(of, "fixed") },
	{ name: "Wrong", about: "", cell: share(of, "wrong") },
	{ name: "Didn't matter", about: "", cell: share(of, "unimportant") },
	{ name: "Left open", about: "", cell: share(of, "open") },
];

/** The findings that never count in the rates above (behavior 16). */
export const OTHER_GROUPS: { title: string; rows: MeasureRow[] }[] = [
	{ title: "Nits", rows: outcomeRows((m) => m.nits) },
	{ title: "Pre-existing problems", rows: outcomeRows((m) => m.preExisting) },
];

export const presetLabel = (preset: string | null): string => preset ?? "Unknown preset";

/** A file at the commit a review read, on GitHub. */
export const fileUrl = (repo: string, { head_sha, file, line }: Pick<Finding, "head_sha" | "file" | "line">): string =>
	`https://github.com/${repo}/blob/${head_sha}/${file.split("/").map(encodeURIComponent).join("/")}${line === null ? "" : `#L${line}`}`;
