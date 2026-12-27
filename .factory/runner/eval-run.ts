// One `claude` run of the incident eval, and the review of a case with it (specs/review-measures.md).
// The review is the stage's own: review-run.ts builds its folder, prompt and agents and reads its
// results. Nothing is posted, pushed or stored, and the run isn't told what it is measured against.
import { cpSync, mkdtempSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findKnownValue, knownSecrets, redactor } from "./redact.ts";
import { BudgetStop, prepareReview, readFindings, readRun, reviewDiff } from "./review-run.ts";
import { runClaude } from "./run-stage.ts";
import { ApiRequest } from "./schemas/trace.ts";
import { heldTokens, readLines, traceFiles } from "./trace-capture.ts";
import type { Settings } from "./types/definition.ts";
import type { CaseClone, EvalCase, EvalReview, EvalRun, EvalRunLimits, ReviewedCase } from "./types/eval.ts";
import type { Env } from "./types/io.ts";
import type { RunOptions } from "./types/trace.ts";

const secrets = () => knownSecrets(process.env, heldTokens());
/** Takes known secrets and token formats out of anything a run wrote. */
export const redact = (value: unknown): unknown => redactor(secrets())(value);

/** Throws when finished text still holds a known secret: redaction reads one string at a time. */
export function noSecrets(text: string): string {
	const found = findKnownValue(text, secrets());
	if (found) throw new Error(`The value of ${found} was still in the results after redaction, so they weren't written.`);
	return text;
}

/** A run's environment without what names the checkout, or the event that started the job. */
export function hideCheckout(env: Env, checkout: string): Env {
	return Object.fromEntries(
		Object.entries(env).flatMap(([k, v]) => {
			if (k === "PATH") return [[k, v?.split(":").filter((p) => !p.startsWith(checkout)).join(":")]];
			return /^(?:GITHUB_|RUNNER_WORKSPACE$|FACTORY_RUN_URL$)/.test(k) || v?.includes(checkout) ? [] : [[k, v]];
		}),
	);
}

/** The hook needs `zod`. Its folder links to the checkout's packages, so this puts a copy there instead. */
export function copyHookPackages(root: string): void {
	const packages = join(root, "runner", "node_modules");
	unlinkSync(packages);
	cpSync(realpathSync(fileURLToPath(new URL("./node_modules/zod", import.meta.url))), join(packages, "zod"), { recursive: true });
}

/** What a run spent by its telemetry, for one that ended without saying. */
async function spentOf(events: string): Promise<number> {
	let total = 0;
	for await (const line of readLines(events)) total += ApiRequest.safeParse(JSON.parse(line)).data?.cost_usd ?? 0;
	return total;
}

/** Runs `claude` once and reads its results with `read`. Its trace is read here and then deleted: it isn't redacted. */
export async function evalRun<T>(stage: string, prompt: string, system: string, settings: Settings, options: RunOptions, { limit, checkout }: EvalRunLimits, read: () => T): Promise<EvalRun<T>> {
	const dir = mkdtempSync(join(tmpdir(), "feanor-eval-trace-"));
	try {
		const env = (e: Env) => hideCheckout(options.env?.(e) ?? e, checkout);
		const run = await runClaude(prompt, { worker: () => ({ meta: {}, body: system }) }, stage, settings, undefined, limit, { ...options, env, dir });
		const files = traceFiles(dir, run.trace?.id ?? "");
		let sawCheckout = false;
		for await (const line of readLines(files.transcript)) sawCheckout ||= line.includes(checkout);
		const known = { cost: run.cost || (await spentOf(files.events)), ms: run.duration_ms, sawCheckout };
		try {
			return { ...known, result: readRun({ ...run, cost: known.cost }, read) };
		} catch (e) {
			const text = String(redact(e instanceof Error ? e.message : String(e)));
			return { ...known, error: text.replace(/\s+/g, " ").slice(0, 300), budget: e instanceof BudgetStop };
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** One review of a case's whole diff, with no fix rounds: what the first review of the pull request would have been. */
export async function reviewCase(c: EvalCase, clone: CaseClone, { name, def, rules, ...limits }: EvalReview): Promise<ReviewedCase> {
	const review = prepareReview({
		name,
		def,
		repo: c.repo,
		git: clone.git,
		pull: { title: c.title, html_url: c.pull, body: c.description },
		head: c.head,
		diff: reviewDiff(clone.dir, { mergeBase: c.base, head: c.head, last: null }),
		request: { request: c.request, replies: [], reports: {} },
		rules,
	});
	try {
		copyHookPackages(review.folder.root);
		// The eval takes the token files away itself, once: runs overlap.
		const { hideTokens: _, ...options } = review.options;
		return await evalRun(name, review.prompt, def.worker, def.settings, options, limits, () => readFindings(review.folder, def.config, [], redact).findings);
	} finally {
		review.close();
	}
}
