// `GET /api/repos/:owner/:repo/tasks/:issue`: the task with its traced steps (the relay's D1 `steps`)
// and its delivery steps, and starting one of those.
import { mutationOptions, type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { get, Ok, POLLED, repoApi, send } from "./client.ts";
import { keys } from "./keys.ts";
import { invalidateTask, Status, Task } from "./tasks.ts";
import { TraceSummary } from "./traces.ts";

/** One finished run of a stage, as the runner traced it. */
export const TaskStep = z.looseObject({
	stage: z.string(),
	run_url: z.string(),
	model: z.string(),
	effort: z.string().nullable(),
	cost_usd: z.number(),
	duration_ms: z.number(),
	/** The route taken, `wait`, `failed` or `gate:<name>`. */
	result: z.string(),
	questions: z.number(),
	/** ISO 8601. */
	started_at: z.string(),
	/** Its run trace: `expired` past the relay's retention, `missing` when it never had one or its upload failed. */
	trace: z.looseObject({ id: z.string().nullable(), status: z.enum(["stored", "expired", "missing"]) }),
});
export type TaskStep = z.infer<typeof TaskStep>;

/** One delivery step of the task's spec: a task of its own, with its tracking issue. */
export const DeliveryStep = z.looseObject({
	step: z.number(),
	issue: z.number(),
	title: z.string(),
	/** Its tracking issue. */
	url: z.string(),
	/** Its mirror in the task's origin, such as a Linear sub-issue. */
	origin: z.looseObject({ label: z.string(), url: z.string().nullable() }).nullable(),
	/** Null until it starts. */
	status: Status.nullable(),
	pr: z.looseObject({ number: z.number(), url: z.string(), merged: z.boolean() }).nullable(),
	startable: z.boolean(),
	/** Why it can't start yet, or null. */
	blocked: z.string().nullable(),
});
export type DeliveryStep = z.infer<typeof DeliveryStep>;

/** The task with its steps, oldest first, its delivery steps in order, and the traces of its stages that were cut off, which have no step. */
export const TaskDetail = z.looseObject({ ...Task.shape, steps: z.array(TaskStep), delivery: z.array(DeliveryStep), interruptedTraces: z.array(TraceSummary) });
export type TaskDetail = z.infer<typeof TaskDetail>;

export const taskQuery = (repo: string, issue: number) =>
	queryOptions({ queryKey: keys.repo(repo).task(issue), queryFn: ({ signal }) => get(repoApi(repo, "tasks", issue), TaskDetail, signal), ...POLLED });

/** Starts a delivery step of the task `parent`: the task's list changes, and the step becomes a task. */
export const startStepMutation = (client: QueryClient, repo: string, parent: number) =>
	mutationOptions({
		mutationFn: (step: number) => send("POST", repoApi(repo, "tasks", parent, "steps", step, "start"), Ok),
		onSuccess: () => invalidateTask(client, repo, parent),
	});

export const useStartStep = (repo: string, parent: number) => useMutation(startStepMutation(useQueryClient(), repo, parent));
