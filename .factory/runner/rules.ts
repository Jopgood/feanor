// The repository rules check after a stage that outputs `pr` (specs/blueprint-harness.md,
// behaviors 17–19): the pull request's changed files, read with `gh`, against `blueprint.rules`.
// `ghFn` runs `gh`, so tests pass a fake.
import { checkRules } from "./gates.ts";
import type { Rule } from "./schemas/blueprint.ts";
import { PullFilesPages } from "./schemas/github.ts";
import { parse } from "./schemas/parse.ts";
import type { RuleCheck, PullRef } from "./types/gates.ts";
import type { GhFn } from "./types/io.ts";

/**
 * The pull requests a stage's `pr` output names: GitHub pull request URLs, `#N` or `N` (in `repo`),
 * alone or in a list. Anything else names none.
 */
export function pullRefs(pr: unknown, repo: string): PullRef[] {
	const one = (v: unknown): PullRef[] => {
		const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
		const url = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(s);
		if (url?.[1] && url[2]) return [{ repo: url[1], number: Number(url[2]), url: `https://github.com/${url[1]}/pull/${url[2]}` }];
		const n = /^#?(\d+)$/.exec(s)?.[1];
		return n && repo ? [{ repo, number: Number(n), url: `https://github.com/${repo}/pull/${n}` }] : [];
	};
	return Array.isArray(pr) ? pr.flatMap(one) : one(pr);
}

/** A pull request's changed files; a renamed file counts under both names. */
export function changedFiles(ghFn: GhFn, ref: Pick<PullRef, "repo" | "number">): string[] {
	const pages = parse(
		PullFilesPages,
		JSON.parse(ghFn(["api", "--paginate", "--slurp", `repos/${ref.repo}/pulls/${ref.number}/files?per_page=100`]) || "[]"),
		`GitHub files of ${ref.repo}#${ref.number}`,
	);
	return [...new Set(pages.flat().flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]))];
}

/** The first pull request in `pr` that breaks `rules`, with what it broke; null when none does. */
export function checkPullRules(ghFn: GhFn, rules: readonly Rule[], pr: unknown, repo: string): RuleCheck | null {
	if (!rules.length) return null;
	for (const ref of pullRefs(pr, repo)) {
		const failures = checkRules(rules, changedFiles(ghFn, ref));
		if (failures.length) return { pr: ref.url, failures };
	}
	return null;
}
