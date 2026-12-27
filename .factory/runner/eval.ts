// The incident eval (specs/review-measures.md, behaviors 21-29): replays the review stage over past pull
// requests with known bugs, and reports what it caught. Nothing is posted, pushed or stored. A case
// (eval-case.ts), its run (eval-run.ts), its judge (eval-judge.ts) and the score (eval-score.ts) are
// separate parts; this file is the command that puts them together.
//
//   node .factory/runner/eval.ts --preset pipeline
//   node .factory/runner/eval.ts --rescore <report folder>     # after editing its verdicts.json; free
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createPurse, MIN_REVIEW_USD, type Purse } from "./eval-budget.ts";
import { cloneAt, fetchCase, loadCases } from "./eval-case.ts";
import { JUDGE_MODEL, JUDGE_USD, judgeCase } from "./eval-judge.ts";
import { noSecrets, reviewCase } from "./eval-run.ts";
import { compareText, reportText, verdictProblem } from "./eval-score.ts";
import { type Git, gitIn } from "./git.ts";
import { hideTokens, rulesAt, settingsOf } from "./review-run.ts";
import { loadFactory } from "./run-stage.ts";
import { Blueprint } from "./schemas/blueprint.ts";
import { type CaseResult, EvalReport, type FindingVerdict, VerdictsFile } from "./schemas/eval.ts";
import { parse } from "./schemas/parse.ts";
import type { CaseClone, EvalCase, SavedEval } from "./types/eval.ts";
import type { ReviewDefinition } from "./types/review.ts";
import { parse as parseYaml } from "./yaml.ts";

const DEFAULT_BUDGET_USD = 50;
/** How many cases run at once. */
const PARALLEL = 3;
/** What `--set` can change: the review stage's settings that affect a single review. */
const SETTABLE = ["model", "effort", "budget_usd", "review.lenses", "review.verifiers", "review.quorum", "review.nits"];
const defaultsDir = join(dirname(fileURLToPath(import.meta.url)), "..");

const USAGE = `node .factory/runner/eval.ts [options]

  --preset <name>     the blueprint preset to review with (default: the repository's)
  --case <id>         one case, not all of them
  --cases <folder>    other cases than evals/review
  --set <name>=<v>    change one setting: ${SETTABLE.join(", ")}
  --rules <folder>    use its AGENTS.md and REVIEW.md, not those at each case's base
  --budget <dollars>  the most the whole eval may cost (default: ${DEFAULT_BUDGET_USD})
  --out <folder>      where the report goes (default: a new temporary folder)
  --compare <report>  also show the difference from an earlier report's folder
  --rescore <report>  score a report again after editing its verdicts.json; runs nothing`;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---------- the review ----------

interface Setting {
	path: string[];
	value: unknown;
}

/** `--set`'s one change. */
export function readSetting(all: readonly string[]): Setting | null {
	const [text, ...more] = all;
	if (more.length) throw new Error("--set can be given once: with two changes, the report couldn't say which one made the difference.");
	if (text === undefined) return null;
	const at = text.indexOf("=");
	const name = text.slice(0, Math.max(at, 0));
	if (!SETTABLE.includes(name) || at === text.length - 1) throw new Error(`--set takes <name>=<value>, with one of: ${SETTABLE.join(", ")}.`);
	const value: unknown = parseYaml(text.slice(at + 1));
	return { path: name.split("."), value };
}

/** The review stage of `checkout`'s own definition, read from the working tree, with the options' changes. */
function loadReview(checkout: string, preset: string | undefined, set: Setting | null) {
	const root = join(checkout, ".factory");
	const load = (change: (stages: Blueprint["stages"]) => Blueprint["stages"]) =>
		loadFactory(root, defaultsDir, (mine) => {
			const stages = change(mine.stages);
			return parse(Blueprint, { ...mine, ...(preset !== undefined && { preset }), ...(stages && { stages }) }, "the blueprint with --preset and --set");
		});
	const names = Object.keys(load((s) => s).reviews ?? {});
	const [name] = names;
	if (name === undefined || names.length > 1) throw new Error(`The eval needs a blueprint with one review stage, and this one has ${names.length}.`);
	const def = load((stages) => {
		if (!set) return stages;
		const stage = stages?.[name] ?? {};
		const [key = "", inner] = set.path;
		return { ...stages, [name]: { ...stage, ...(inner === undefined ? { [key]: set.value } : { review: { ...stage.review, [inner]: set.value } }) } };
	});
	const review = def.reviews?.[name];
	if (!review) throw new Error(`The blueprint has no review stage "${name}".`);
	return { name, def: review, settings: settingsOf(review, def.factory.blueprint?.stages?.[name]) };
}

/** `--rules`: the rule files of a folder. */
function readRules(folder: string): Map<string, string> {
	const found = ["AGENTS.md", "REVIEW.md"].filter((f) => existsSync(join(folder, f)));
	if (!found.length) throw new Error(`--rules ${folder} has neither AGENTS.md nor REVIEW.md.`);
	return new Map(found.map((f) => [f, readFileSync(join(folder, f), "utf8")]));
}

// ---------- the report folder ----------

/** Reads a report folder, or the `report.json` in one. Throws when its verdicts don't fit its findings. */
function readReport(path: string): SavedEval & { folder: string } {
	const folder = existsSync(path) && !statSync(path).isDirectory() ? dirname(path) : path;
	const read = (name: string): unknown => {
		const file = join(folder, name);
		if (!existsSync(file)) throw new Error(`${folder} is not a report: it has no ${name}.`);
		try {
			return JSON.parse(readFileSync(file, "utf8"));
		} catch {
			throw new Error(`${file} isn't valid JSON.`);
		}
	};
	const report = parse(EvalReport, read("report.json"), join(folder, "report.json"));
	const verdicts = parse(VerdictsFile, read("verdicts.json"), join(folder, "verdicts.json"));
	for (const c of report.cases) {
		// A case whose judge failed can be judged by hand: with all its verdicts it counts.
		if (c.status === "failed" && c.findings.length && verdicts[c.id]?.length) {
			c.status = "reviewed";
			delete c.reason;
		}
		const problem = c.status === "reviewed" ? verdictProblem(c, verdicts[c.id] ?? []) : null;
		if (problem) throw new Error(`${join(folder, "verdicts.json")}, case ${c.id}: ${problem}.`);
	}
	return { folder, report, verdicts };
}

const json = (data: unknown): string => `${JSON.stringify(data, null, 2)}\n`;

function writeText(folder: string, saved: SavedEval, before: SavedEval | null): string {
	const text = noSecrets(`${reportText(saved)}${before ? `\n${compareText(before, saved)}` : ""}`);
	writeFileSync(join(folder, "report.md"), text);
	return text;
}

function writeReport(folder: string, saved: SavedEval, before: SavedEval | null): string {
	writeFileSync(join(folder, "report.json"), noSecrets(json(saved.report)));
	writeFileSync(join(folder, "verdicts.json"), noSecrets(json(saved.verdicts)));
	return writeText(folder, saved, before);
}

// ---------- running the cases ----------

interface EvalContext {
	checkout: string;
	fixes: Git;
	name: string;
	def: ReviewDefinition;
	/** The review stage's own limit, or null. */
	limit: number | null;
	rules: ReadonlyMap<string, string> | null;
	purse: Purse;
}

const NO_MONEY = "the eval's money ran out before it";

const notRun = (c: EvalCase): CaseResult => ({
	id: c.id,
	pull: c.pull,
	base: c.base,
	head: c.head,
	known: c.bugs.map(({ id, title }) => ({ id, title })),
	status: "not_run",
	reason: "the eval was cut off before it",
	cost_usd: 0,
	judge_cost_usd: 0,
	duration_ms: 0,
	rules: [],
	findings: [],
});

/** Reviews one case and has it judged, within what the purse gives it. */
async function runCase(c: EvalCase, ctx: EvalContext): Promise<{ result: CaseResult; verdicts: FindingVerdict[] | null }> {
	const { checkout, purse, def } = ctx;
	const none = notRun(c);
	const own = ctx.limit ?? Number.POSITIVE_INFINITY;
	const taken = await purse.take(own + JUDGE_USD, MIN_REVIEW_USD + JUDGE_USD);
	if (taken === null) return { result: { ...none, reason: NO_MONEY }, verdicts: null };
	let review = 0;
	let judge = 0;
	let clone: CaseClone | null = null;
	try {
		clone = cloneAt(checkout, c.head);
		const rules = ctx.rules ?? rulesAt(clone.git, c.base);
		const limit = Math.min(own, taken - JUDGE_USD);
		const reviewed = await reviewCase(c, clone, { name: ctx.name, def, rules, limit, checkout });
		review = reviewed.cost;
		const known = (): CaseResult => ({ ...none, rules: [...rules.keys()], cost_usd: review, judge_cost_usd: judge, duration_ms: reviewed.ms, ...(reviewed.sawCheckout && { saw_checkout: true }) });
		// Stopped at less than its own limit, it is the eval that had too little, not the review that failed.
		if (reviewed.error !== undefined)
			return { result: reviewed.budget && limit < own ? { ...known(), reason: `the eval's money ran out during its review: ${reviewed.error}` } : { ...known(), status: "failed", reason: `the review: ${reviewed.error}` }, verdicts: null };
		const findings = reviewed.result;
		// Nothing to judge.
		if (!findings.length) return { result: { ...known(), status: "reviewed", reason: undefined }, verdicts: [] };
		let error = "";
		// A judge that wrote no usable file is asked once more, within the same reservation: the review is already paid for.
		for (let left = JUDGE_USD, tries = 0; tries < 2 && left >= 0.1; tries++) {
			const judged = await judgeCase(c, clone, findings, { fixes: ctx.fixes, def, limit: left, checkout });
			judge += judged.cost;
			left -= judged.cost;
			if (judged.error === undefined) return { result: { ...known(), status: "reviewed", reason: undefined, findings }, verdicts: judged.result };
			error = judged.error;
			if (judged.budget) break;
		}
		return { result: { ...known(), status: "failed", reason: `the judge: ${error}`, findings }, verdicts: null };
	} catch (e) {
		return { result: { ...none, status: "failed", reason: errorText(e).replaceAll(checkout, "<checkout>"), cost_usd: review, judge_cost_usd: judge }, verdicts: null };
	} finally {
		clone?.close();
		purse.settle(taken, review + judge);
	}
}

// ---------- the command ----------

export async function main(args: string[]): Promise<number> {
	const { values: o } = parseArgs({
		args,
		options: {
			preset: { type: "string" },
			case: { type: "string" },
			cases: { type: "string" },
			set: { type: "string", multiple: true },
			rules: { type: "string" },
			budget: { type: "string" },
			out: { type: "string" },
			compare: { type: "string" },
			rescore: { type: "string" },
			help: { type: "boolean" },
		},
	});
	if (o.help) {
		console.log(USAGE);
		return 0;
	}
	const before = o.compare === undefined ? null : readReport(resolve(o.compare));
	if (o.rescore !== undefined) {
		const other = Object.keys(o).filter((k) => k !== "rescore" && k !== "compare");
		if (other.length) throw new Error(`--rescore runs nothing, so it can't be used with --${other[0]}.`);
		const saved = readReport(resolve(o.rescore));
		console.log(writeText(saved.folder, saved, before));
		return 0;
	}

	const set = readSetting(o.set ?? []);
	const budget = Number(o.budget ?? DEFAULT_BUDGET_USD);
	if (!Number.isFinite(budget) || budget < MIN_REVIEW_USD + JUDGE_USD) throw new Error(`--budget takes an amount in dollars, at least ${MIN_REVIEW_USD + JUDGE_USD}: less can't pay for one case.`);
	const checkout = gitIn(process.cwd())("rev-parse", "--show-toplevel").trim();
	const git = gitIn(checkout);
	const all = loadCases(o.cases === undefined ? join(checkout, "evals", "review") : resolve(o.cases));
	const cases = o.case === undefined ? all : all.filter((c) => c.id === o.case);
	if (!cases.length) throw new Error(`There is no case "${o.case}". The cases are: ${all.map((c) => c.id).join(", ")}.`);
	const { name, def, settings } = loadReview(checkout, o.preset, set);
	const rules = o.rules === undefined ? null : readRules(resolve(o.rules));
	// One at a time: git locks the checkout while it fetches. A case that can't be run stops the eval here, before it costs anything.
	for (const c of cases) fetchCase(git, c);

	const folder = o.out === undefined ? mkdtempSync(join(tmpdir(), "feanor-eval-")) : resolve(o.out);
	mkdirSync(folder, { recursive: true });
	if (existsSync(join(folder, "report.json"))) throw new Error(`${folder} already holds a report. Give --out another folder.`);
	const results = new Map<string, CaseResult>();
	const verdicts: VerdictsFile = {};
	/** All of `report.json` but the cases. */
	const about = {
		created_at: new Date().toISOString(),
		commit: git("rev-parse", "HEAD").trim(),
		changed: git("status", "--porcelain", "--", ".factory").trim() !== "",
		preset: def.settings.preset,
		settings,
		nits: def.config.nits,
		set: o.set?.[0] ?? null,
		rules: o.rules ?? null,
		judge_model: JUDGE_MODEL,
		budget_usd: budget,
	};
	// Written after each case, so an eval that is cut off keeps what it paid for.
	const save = (): string => writeReport(folder, { report: { ...about, cases: cases.map((c) => results.get(c.id) ?? notRun(c)) }, verdicts }, before);
	save();
	const ctx: EvalContext = { checkout, fixes: git, name, def, limit: settings.budget_usd ?? null, rules, purse: createPurse(budget) };
	const queue = [...cases];
	const restoreTokens = hideTokens();
	try {
		await Promise.all(
			Array.from({ length: PARALLEL }, async () => {
				for (let c = queue.shift(); c; c = queue.shift()) {
					console.log(`${c.id}: started`);
					const done = await runCase(c, ctx);
					results.set(c.id, done.result);
					if (done.verdicts) verdicts[c.id] = done.verdicts;
					save();
					console.log(`${c.id}: ${done.result.status.replace("_", " ")}${done.result.reason ? ` (${done.result.reason})` : ""}, $${(done.result.cost_usd + done.result.judge_cost_usd).toFixed(2)}`);
				}
			}),
		);
	} finally {
		restoreTokens();
	}
	console.log(`\n${save()}\nReport: ${folder}`);
	// The report says what failed. With nothing to score, the command did too.
	return [...results.values()].some((r) => r.status === "reviewed") ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = await main(process.argv.slice(2));
	} catch (e) {
		console.error(errorText(e));
		process.exitCode = 1;
	}
}
