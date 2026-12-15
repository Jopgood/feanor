// `GET /api/repos/:owner/:repo/tasks/:issue/pr`: a task's pull request, and Send review to factory.
import { mutationOptions, type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { get, POLLED, repoApi, send } from "./client.ts";
import { keys } from "./keys.ts";
import { invalidateTask } from "./tasks.ts";

export const CheckState = z.enum(["passed", "failed", "pending", "held"]);
export type CheckState = z.infer<typeof CheckState>;

const PullRequest = z.looseObject({
	number: z.number(),
	title: z.string(),
	url: z.string(),
	state: z.enum(["draft", "ready", "merged", "closed"]),
	head: z.string().nullable(),
	fork: z.boolean(),
	files: z.number(),
	additions: z.number(),
	deletions: z.number(),
});

/** `pr` is null when the task has no pull request. */
export const PullRequestView = z.union([
	z.looseObject({ pr: z.null() }),
	z.looseObject({
		pr: PullRequest,
		checks: z.array(z.looseObject({ name: z.string(), state: CheckState, url: z.string().nullable() })),
		held: z.number(),
		threads: z.looseObject({
			open: z.number(),
			latest: z.array(z.looseObject({ author: z.string(), body: z.string(), path: z.string().nullable(), line: z.number().nullable(), url: z.string() })),
		}),
		review: z.looseObject({ id: z.number(), reviewer: z.string(), state: z.string(), submittedAt: z.string(), url: z.string() }).nullable(),
	}),
]);
export type PullRequestView = z.infer<typeof PullRequestView>;

export const pullRequestQuery = (repo: string, issue: number) =>
	queryOptions({ queryKey: keys.repo(repo).pr(issue), queryFn: ({ signal }) => get(repoApi(repo, "tasks", issue, "pr"), PullRequestView, signal), ...POLLED });

/**
 * The pull request for a task, for the Activity view's links: `null` while loading, without a task,
 * or when GitHub can't say. It doesn't poll; no pull request link is the answer when GitHub can't say.
 */
export function usePullRequest(repo: string | null, issue: number | null) {
	const pr = useQuery({
		...pullRequestQuery(repo ?? "", issue ?? 0),
		enabled: repo !== null && issue !== null,
		refetchInterval: false,
		staleTime: 5 * 60_000,
	});
	return pr.data?.pr ?? null;
}

export const SentReview = z.looseObject({ ok: z.literal(true), review: z.number() });

export const sendReviewMutation = (client: QueryClient, repo: string, issue: number) =>
	mutationOptions({
		mutationFn: () => send("POST", repoApi(repo, "tasks", issue, "review"), SentReview, {}),
		onSuccess: () => invalidateTask(client, repo, issue),
	});

/** Sends the pull request's latest review to the factory (a `github-review` dispatch). */
export const useSendReview = (repo: string, issue: number) => useMutation(sendReviewMutation(useQueryClient(), repo, issue));
