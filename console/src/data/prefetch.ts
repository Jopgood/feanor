// The route loaders' prefetches (specs/data-access-layer.md, behavior 13): a direct link starts its
// requests before the components mount. Nothing waits for them; each view still shows Loading
// until its own query answers, and a query answered in the last poll interval (`POLLED`'s
// `staleTime`) isn't asked again.
import type { QueryClient } from "@tanstack/react-query";
import { automationsQuery, blueprintQuery } from "./blueprint.ts";
import { pullRequestQuery } from "./pull-requests.ts";
import { taskReviewsQuery } from "./reviews.ts";
import { runsQuery } from "./runs.ts";
import { taskQuery } from "./steps.ts";
import { tasksQuery } from "./tasks.ts";
import { traceQuery } from "./traces.ts";

/** A repository's queries: what `/r/$owner/$name` polls for every view. */
export function prefetchRepo(client: QueryClient, repo: string): void {
	void client.prefetchQuery(tasksQuery(repo));
	void client.prefetchQuery(runsQuery(repo));
	void client.prefetchQuery(blueprintQuery(repo));
	void client.prefetchQuery(automationsQuery(repo));
}

/** A task's detail, pull request and findings. */
export function prefetchTask(client: QueryClient, repo: string, issue: number): void {
	void client.prefetchQuery(taskQuery(repo, issue));
	void client.prefetchQuery(pullRequestQuery(repo, issue));
	void client.prefetchQuery(taskReviewsQuery(repo, issue));
}

/** A trace and its spans. Its transcript, which can be large, waits until a span is opened. */
export function prefetchTrace(client: QueryClient, repo: string, id: string): void {
	void client.prefetchQuery(traceQuery(repo, id));
}
