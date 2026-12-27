// The incident eval's parts (eval.ts): a case (eval-case.ts), a review run of it (eval-run.ts), its
// judge (eval-judge.ts) and the score (eval-score.ts). Each part only knows these types of the others.
import type { Git } from "../git.ts";
import type { CaseFile, CaseResult, EvalReport, FindingVerdict, VerdictsFile } from "../schemas/eval.ts";
import type { Finding } from "../schemas/review.ts";
import type { ReviewDefinition } from "./review.ts";

/** A case file, with what its name and address say. */
export interface EvalCase extends CaseFile {
	/** The file's name, without `.yaml`. */
	id: string;
	repo: string;
	number: number;
}

/** A case's repository as it was at its head commit. */
export interface CaseClone {
	git: Git;
	dir: string;
	/** Removes it. */
	close: () => void;
}

/** What one `claude` run of the eval gets besides its prompt. */
export interface EvalRunLimits {
	/** The most it may cost. */
	limit: number;
	/** Where the fixes are on this machine: kept out of the run's environment, and looked for in its transcript. */
	checkout: string;
}

export interface EvalReview extends EvalRunLimits {
	/** The review stage's name. */
	name: string;
	def: ReviewDefinition;
	/** The rule files' texts, by name. */
	rules: ReadonlyMap<string, string>;
}

/** What a run came to, whether or not it finished. */
export type EvalRun<T> = { cost: number; ms: number; sawCheckout: boolean } & (
	| { result: T; error?: undefined }
	/** `budget`: it stopped at its limit. */
	| { error: string; budget: boolean }
);

export type ReviewedCase = EvalRun<Finding[]>;
export type JudgedCase = EvalRun<FindingVerdict[]>;

/** One case's result against its known bugs. */
export interface CaseScore {
	result: CaseResult;
	/** Known bugs by ID. */
	caught: string[];
	near: string[];
	missed: string[];
	/** Confirmed bugs, and how many of them are wrong. */
	bugs: number;
	wrong: number;
}

/** The whole eval's. Only cases with a finished review and judge are in the counts; the costs hold every case. */
export interface EvalScore {
	cases: CaseScore[];
	known: number;
	caught: number;
	near: number;
	bugs: number;
	wrong: number;
	cost: number;
	ms: number;
}

/** A report folder's contents. */
export interface SavedEval {
	report: EvalReport;
	verdicts: VerdictsFile;
}
