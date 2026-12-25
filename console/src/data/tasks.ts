// A repository's tasks, every repository's open tasks, and the task actions (reply, approve, retry,
// stop), which invalidate what they change (specs/data-access-layer.md, behavior 12).
import { mutationOptions, type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { get, Ok, POLLED, repoApi, send } from "./client.ts";
import { keys } from "./keys.ts";

export const Status = z.enum(["waiting", "running", "failed", "done"]);
export type Status = z.infer<typeof Status>;

export const StageStatus = z.enum(["waiting", "running", "failed", "done", "pending"]);
export type StageStatus = z.infer<typeof StageStatus>;

const TaskShape = {
	issue: z.number(),
	title: z.string(),
	url: z.string(),
	updatedAt: z.string(),
	status: Status,
	error: z.string().optional(),
	stage: z.string(),
	/** Where it was asked from, with the item's name and link there. */
	origin: z.looseObject({ integration: z.string(), name: z.string(), label: z.string().nullable(), url: z.string().nullable() }),
	requester: z.string().nullable(),
	/** What a task from the console asked for. */
	request: z.string().nullable(),
	/** Its first run hasn't begun it yet. */
	pending: z.boolean(),
	thread: z.array(z.looseObject({ from: z.string(), text: z.string(), unposted: z.boolean().optional() })),
	outputs: z.record(z.string(), z.record(z.string(), z.unknown())),
	runs: z.array(z.looseObject({ url: z.string(), stage: z.string().nullable() })),
	costUsd: z.number(),
	progress: z.array(z.looseObject({ stage: z.string(), status: StageStatus })),
};

export const Task = z.looseObject(TaskShape);
export type Task = z.infer<typeof Task>;

/** `GET /api/repos/:owner/:repo/tasks`. */
export const TaskList = z.looseObject({ tasks: z.array(Task) });
export type TaskList = z.infer<typeof TaskList>;

/** A row of `GET /api/tasks?scope=all`: a task labelled with its repository. */
export const RepoTask = z.looseObject({ ...TaskShape, repo: z.string() });
export type RepoTask = z.infer<typeof RepoTask>;

/** `GET /api/tasks?scope=all`. A repository that failed to load is in `errors`; the rest still come back. */
export const AllTasks = z.looseObject({
	tasks: z.array(RepoTask),
	errors: z.array(z.looseObject({ repo: z.string(), message: z.string() })),
});
export type AllTasks = z.infer<typeof AllTasks>;

export const tasksQuery = (repo: string) =>
	queryOptions({ queryKey: keys.repo(repo).tasks(), queryFn: ({ signal }) => get(repoApi(repo, "tasks"), TaskList, signal), ...POLLED });

export const allTasksQuery = () =>
	queryOptions({ queryKey: keys.tasks.all(), queryFn: ({ signal }) => get("/api/tasks?scope=all", AllTasks, signal), ...POLLED });

/** What a task action or a review changes: the task's detail and pull request, its repository's tasks and all tasks. */
export const invalidateTask = (client: QueryClient, repo: string, issue: number) =>
	Promise.all(
		[keys.repo(repo).task(issue), keys.repo(repo).pr(issue), keys.repo(repo).tasks(), keys.tasks.all()].map((queryKey) =>
			client.invalidateQueries({ queryKey, exact: true }),
		),
	);

export type TaskAction = "reply" | "approve" | "retry" | "stop";

export const taskActionMutation = (client: QueryClient, repo: string, issue: number) =>
	mutationOptions({
		mutationFn: ({ action, text }: { action: TaskAction; text?: string }) => send("POST", repoApi(repo, "tasks", issue, action), Ok, { text }),
		onSuccess: () => invalidateTask(client, repo, issue),
	});

/** Reply, approve, retry or stop a task: a `factory-event` dispatch, then the task refreshes. */
export const useTaskAction = (repo: string, issue: number) => useMutation(taskActionMutation(useQueryClient(), repo, issue));
