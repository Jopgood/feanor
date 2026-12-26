// What a review run writes in its working folder (review-run.ts), what the fixing stage answers, and
// what the review stage keeps in the task state. `claude`'s agents write the first three, in the
// formats review-prompt.ts gives them.
import * as z from "zod";
import { Severity, Verdict } from "./review.ts";

/** Anything that isn't a line number reads as none: the finding is then about the whole file. */
const Line = z.number().int().positive().nullable().catch(null);

const reported = {
	/** From the repository's root. */
	file: z.string().min(1),
	line: Line,
	title: z.string().min(1),
	detail: z.string(),
	verdict: Verdict,
	severity: Severity,
};

/** `finders/<lens>.json`. */
export const FinderReport = z.looseObject({ findings: z.array(z.looseObject(reported)) });

/** One entry of `findings.json`. An open bug checked again keeps its `id`. */
export const MergedFinding = z.looseObject({ id: z.string().min(1), lens: z.string().min(1), ...reported });
export type MergedFinding = z.infer<typeof MergedFinding>;

/** `findings.json`: the finders' reports merged, and the open bugs at their current lines. */
export const MergedFindings = z.looseObject({
	findings: z.array(MergedFinding).refine((all) => new Set(all.map((f) => f.id)).size === all.length, "must each have their own id"),
	/** New findings left out because there were too many. */
	dropped: z.number().int().nonnegative().default(0),
});
export type MergedFindings = z.infer<typeof MergedFindings>;

/** One vote in `votes/<n>.json`. A finding that isn't real needs no verdict. */
export const FileVote = z
	.looseObject({ id: z.string().min(1), real: z.boolean(), verdict: Verdict.nullish(), severity: Severity.nullish(), reason: z.string() })
	.refine((v) => !v.real || (v.verdict && v.severity), "a real finding needs a verdict and a severity");
export type FileVote = z.infer<typeof FileVote>;

export const VerifierVotes = z.looseObject({ votes: z.array(FileVote) });

/** One entry of the fixing stage's `fixes` output. */
export const Fix = z.looseObject({
	id: z.string(),
	changed: z.boolean(),
	note: z.string(),
	/** The commit that fixed it, as the stage named it: git.ts checks it. */
	commit: z.string().nullish().catch(null),
});
export type Fix = z.infer<typeof Fix>;

/** A confirmed bug that isn't fixed yet. */
export const OpenBug = z.looseObject({
	/** Stays the same while the bug is open. */
	id: z.string(),
	lens: z.string(),
	severity: Severity,
	file: z.string(),
	line: z.number().nullable(),
	title: z.string(),
	detail: z.string(),
	votes_real: z.number(),
	votes: z.number(),
	/** Why the fixing stage changed nothing, when it said so. */
	reason: z.string().nullish(),
	/** The stored finding, for `carried_from`. */
	review_id: z.string(),
	seq: z.number(),
});
export type OpenBug = z.infer<typeof OpenBug>;

export const ReviewStatus = z.enum(["clean", "open_bugs", "incomplete", "skipped"]);
export type ReviewStatus = z.infer<typeof ReviewStatus>;

/** A review stage's outputs in the task state. Everything else about a review is in D1. */
export const ReviewOutputs = z.looseObject({
	pr: z.string().nullable(),
	/** The last reviewed commit, or null before the first review that finished. */
	head: z.string().nullable(),
	/** Reviews of this task that finished. */
	rounds: z.number(),
	status: ReviewStatus,
	/** Why the review was skipped or isn't complete. */
	reason: z.string().optional(),
	/** Bugs found and since fixed. */
	fixed: z.number(),
	nits: z.number(),
	pre_existing: z.number(),
	/** The posted GitHub review. */
	url: z.string().nullable(),
	open_bugs: z.array(OpenBug),
});
export type ReviewOutputs = z.infer<typeof ReviewOutputs>;
