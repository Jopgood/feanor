// Git in the checkout, for the parts of the runner that read a pull request's commits (review-run.ts
// and feedback.ts).
import { spawnSync } from "node:child_process";

/** Runs git in the checkout. A stage can have left hooks there, and they would run with the job's tokens. */
export function gitIn(cwd: string) {
	return (...args: string[]): string => {
		const r = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", maxBuffer: 1 << 30 });
		if (r.status !== 0) throw new Error(`git ${args.find((a) => !a.startsWith("-")) ?? ""} failed: ${(r.stderr || (r.error?.message ?? "")).trim().slice(0, 300)}`);
		return r.stdout;
	};
}
export type Git = ReturnType<typeof gitIn>;

export function fetchCommit(git: Git, ref: string): string {
	git("fetch", "--quiet", "--no-tags", "origin", ref);
	return git("rev-parse", "FETCH_HEAD").trim();
}

/** A pull request's head and its base branch as they are now, and where they parted. */
export function pullRange(git: Git, number: number, baseRef: string): { head: string; base: string; mergeBase: string } {
	const head = fetchCommit(git, `refs/pull/${number}/head`);
	const base = fetchCommit(git, `refs/heads/${baseRef}`);
	return { head, base, mergeBase: git("merge-base", base, head).trim() };
}

export const works = (run: () => unknown): boolean => {
	try {
		run();
		return true;
	} catch {
		return false;
	}
};

/**
 * The full SHA of a commit a stage named, when it is one of the pull request's own: behind `head`, and
 * not already in its base. Null for anything else, a branch's name included. `reviewed` leaves out the
 * commits a review had already seen: none of them can have fixed a bug it found.
 */
export function pullCommit(git: Git, named: unknown, { head, mergeBase, reviewed = null }: { head: string; mergeBase: string; reviewed?: string | null }): string | null {
	if (typeof named !== "string" || !/^[0-9a-f]{7,64}$/i.test(named.trim())) return null;
	const behind = (sha: string, of: string) => works(() => git("merge-base", "--is-ancestor", sha, of));
	try {
		const sha = git("rev-parse", "--verify", "--quiet", "--end-of-options", `${named.trim()}^{commit}`).trim();
		// A branch can be named like a SHA.
		if (!sha.startsWith(named.trim().toLowerCase())) return null;
		return behind(sha, head) && !behind(sha, mergeBase) && !(reviewed && behind(sha, reviewed)) ? sha : null;
	} catch {
		return null;
	}
}
