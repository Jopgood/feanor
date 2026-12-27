// The incident eval's cases (specs/review-measures.md): reading them, and a clone of the repository that
// ends at a case's head commit. Nothing here knows how a case is run or judged.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type Git, gitIn, works } from "./git.ts";
import { CaseFile } from "./schemas/eval.ts";
import { parse } from "./schemas/parse.ts";
import type { CaseClone, EvalCase } from "./types/eval.ts";
import { parse as parseYaml } from "./yaml.ts";

/** The cases in a folder, by name. Throws when there are none, or one doesn't parse. */
export function loadCases(folder: string): EvalCase[] {
	const files = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith(".yaml")).sort() : [];
	if (!files.length) throw new Error(`There are no cases (<id>.yaml) in ${folder}.`);
	return files.map((f) => {
		const c = parse(CaseFile, parseYaml(readFileSync(join(folder, f), "utf8")), join(folder, f));
		const [owner, repo, , number] = new URL(c.pull).pathname.slice(1).split("/");
		return { ...c, id: basename(f, ".yaml"), repo: `${owner}/${repo}`, number: Number(number) };
	});
}

const has = (git: Git, sha: string): boolean => works(() => git("cat-file", "-e", `${sha}^{commit}`));
const behind = (git: Git, sha: string, of: string): boolean => works(() => git("merge-base", "--is-ancestor", sha, of));

/** Gets a case's commits into the checkout, and throws when they can't be what the case says. */
export function fetchCase(git: Git, c: EvalCase): void {
	if (!has(git, c.head)) git("fetch", "--quiet", "--no-tags", "origin", `refs/pull/${c.number}/head`);
	for (const sha of [c.head, c.base, ...c.bugs.map((b) => b.fix)]) if (!has(git, sha)) git("fetch", "--quiet", "--no-tags", "origin", sha);
	if (!behind(git, c.base, c.head)) throw new Error(`Case ${c.id}: its base commit isn't behind its head.`);
	for (const b of c.bugs) if (behind(git, b.fix, c.head)) throw new Error(`Case ${c.id}: the fix of ${b.id} is already in its head commit.`);
}

/** A new repository with the commits up to `commit` and no others, and nothing that names where they came from. */
export function cloneAt(checkout: string, commit: string): CaseClone {
	const dir = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "feanor-case-"));
	const close = () => rmSync(dir, { recursive: true, force: true });
	try {
		const git = gitIn(dir);
		git("init", "--quiet", "--initial-branch=case");
		git("fetch", "--quiet", "--no-tags", checkout, commit);
		// It holds the checkout's path.
		rmSync(join(dir, ".git", "FETCH_HEAD"), { force: true });
		git("update-ref", "refs/heads/case", commit);
		return { git, dir, close };
	} catch (e) {
		close();
		throw e;
	}
}
