// The incident eval (specs/review-measures.md, behaviors 21-29): a case file in `evals/review/`, what
// the judge writes, and the two files of a report folder that are read back (`report.json` and
// `verdicts.json`, which a person may have edited).
import * as z from "zod";
import { Finding, ReviewSettings, Sha } from "./review.ts";

const text = z.string().trim().min(1);

/** A bug that was found after its pull request merged. */
export const KnownBug = z.looseObject({
	id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "expected lowercase letters, digits and `-`"),
	title: text,
	/** The root cause: a finding has to name this one to count. Only the judge sees it. */
	cause: text,
	/** The commit on the default branch that fixed it, and its pull request. Only the judge sees them. */
	fix: Sha,
	fixed_in: z.url(),
});
export type KnownBug = z.infer<typeof KnownBug>;

/** `evals/review/<id>.yaml`. */
export const CaseFile = z.looseObject({
	pull: z.string().regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/, "expected a pull request's address"),
	/** The commit the pull request's branch left the default branch at, and its last one. */
	base: Sha,
	head: Sha,
	title: text,
	description: z.string(),
	/** What the task asked for. */
	request: text,
	bugs: z
		.array(KnownBug)
		.min(1)
		.refine((all) => new Set(all.map((b) => b.id)).size === all.length, "must each have their own id"),
});
export type CaseFile = z.infer<typeof CaseFile>;

/** What the judge, or a person after it, says about one finding. */
export const FindingVerdict = z.looseObject({
	/** The finding's number in the review. */
	seq: z.number().int().positive(),
	/** The known bug with the same root cause, or null. */
	known: z.string().nullable(),
	/** For a finding that is no known bug: whether it holds. */
	verdict: z.enum(["plausible", "wrong"]).nullish(),
	reason: z.string(),
});
export type FindingVerdict = z.infer<typeof FindingVerdict>;

/** What the judge writes. */
export const JudgeFile = z.looseObject({ verdicts: z.array(FindingVerdict) });

/** `verdicts.json`: the verdicts by case. */
export const VerdictsFile = z.record(z.string(), z.array(FindingVerdict));
export type VerdictsFile = z.infer<typeof VerdictsFile>;

/** `failed`: the review or its judge didn't finish. `not_run`: the eval's money ran out first. */
export const CaseStatus = z.enum(["reviewed", "failed", "not_run"]);

const usd = z.number().nonnegative();

export const CaseResult = z.looseObject({
	id: z.string(),
	pull: z.string(),
	base: z.string(),
	head: z.string(),
	known: z.array(KnownBug.pick({ id: true, title: true })),
	status: CaseStatus,
	/** Why it failed or didn't run. */
	reason: z.string().optional(),
	cost_usd: usd,
	judge_cost_usd: usd,
	duration_ms: usd,
	/** The rule files the review was given. */
	rules: z.array(z.string()),
	findings: z.array(Finding),
	/** Set when a run's transcript names this checkout, where the fixes are: its catches can't be trusted. */
	saw_checkout: z.boolean().optional(),
});
export type CaseResult = z.infer<typeof CaseResult>;

/** `report.json`. The scores aren't in it: they are worked out from it and `verdicts.json`. */
export const EvalReport = z.looseObject({
	created_at: z.string(),
	/** Feanor's commit, and whether `.factory/` had changes on top of it. */
	commit: z.string(),
	changed: z.boolean(),
	preset: z.string(),
	settings: ReviewSettings,
	nits: z.boolean(),
	/** The `--set`, when there was one. */
	set: z.string().nullable(),
	/** The `--rules` folder, or null for the rules at each case's base. */
	rules: z.string().nullable(),
	judge_model: z.string(),
	budget_usd: usd,
	cases: z.array(CaseResult),
});
export type EvalReport = z.infer<typeof EvalReport>;
