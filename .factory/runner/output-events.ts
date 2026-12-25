// What the repository's output connections may want to hear about a task (specs/integrations.md,
// behavior 6): the runner sends each event to the relay, which tells the connections that chose it.
import { causeText } from "./report.ts";
import { pullRefs } from "./rules.ts";
import { PullRequest } from "./schemas/github.ts";
import { parse } from "./schemas/parse.ts";
import type { StageOutputs, TaskState } from "./schemas/state.ts";
import type { GhFn } from "./types/io.ts";
import type { PullRef } from "./types/gates.ts";
import type { OutputEvents, SendEvent } from "./types/task.ts";

/** How a task stands once a stage has settled, as an event, or null while it goes on. A failed stage waits for a retry, and a task stopped by a merge doesn't finish. */
export const settledKind = ({ failed, waiting, done, stopped }: Pick<TaskState, "failed" | "waiting" | "done" | "stopped">): "task_failed" | "question" | "task_done" | null =>
	failed || stopped ? "task_failed" : waiting ? "question" : done ? "task_done" : null;

/**
 * A task's events in this run. `ready` are the pull requests that were already ready for review when
 * the run began, which aren't told again. Nothing here throws: an event that can't be sent, as with a
 * relay from before them, is a warning.
 */
export function outputEvents({ repo, gh, send }: { repo: string; gh: GhFn; send: SendEvent }, outputs: Record<string, StageOutputs>): OutputEvents {
	const warn = (what: string, e: unknown) => console.log(`::warning::${what}: ${causeText(e)}`);
	const pulls = (all: Record<string, StageOutputs>): PullRef[] =>
		Object.values(all).flatMap((o) => pullRefs(o.pr, repo)).filter((p) => p.repo.toLowerCase() === repo.toLowerCase());
	const isReady = (p: PullRef): boolean => {
		try {
			const pull = parse(PullRequest, JSON.parse(gh(["api", `repos/${p.repo}/pulls/${p.number}`])), `GitHub pull request ${p.url}`);
			return pull.state === "open" && pull.draft === false;
		} catch (e) {
			warn(`Couldn't read whether ${p.url} is ready for review`, e);
			return false;
		}
	};
	const newlyReady = (all: Record<string, StageOutputs>): string[] => {
		const found = [...new Map(pulls(all).map((p) => [p.url, p])).values()].filter((p) => !ready.has(p.url) && isReady(p)).map((p) => p.url);
		for (const url of found) ready.add(url);
		return found;
	};
	const ready = new Set<string>();
	newlyReady(outputs);
	return {
		async settled(state) {
			const events: Parameters<SendEvent>[0][] = newlyReady(state.outputs ?? {}).map((pr) => ({ kind: "pull_request_ready", pr }));
			const kind = settledKind(state);
			if (kind) events.push({ kind });
			for (const event of events) await send(event).catch((e: unknown) => warn(`The event ${event.kind} wasn't sent to the output connections`, e));
		},
	};
}
