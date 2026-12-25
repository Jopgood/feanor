// The pull request a task produced, from its stages' outputs.
import type { TaskState } from "../../runner/schemas/state.ts";

const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/;

/** The number of a pull request's address, when it is in `repo`. */
export function pullNumber(url: unknown, repo: string): number | null {
	const m = typeof url === "string" ? PR_URL.exec(url) : null;
	return m && m[1]?.toLowerCase() === repo.toLowerCase() ? Number(m[2]) : null;
}

/** The pull request a task produced, as `{ n, url }`, if it is in `repo`. Implement's PR wins over the spec's. */
export function taskPullRequest(task: Pick<TaskState, "outputs">, repo: string): { n: number; url: string } | null {
	const outs = task.outputs ?? {};
	const urls = [outs.implement?.pr, ...Object.values(outs).map((o) => o?.pr), ...Object.values(outs).map((o) => o?.spec_pr)];
	for (const url of urls) {
		const n = pullNumber(url, repo);
		if (n !== null && typeof url === "string") return { n, url };
	}
	return null;
}
