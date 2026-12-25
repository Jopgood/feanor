// New task (specs/integrations.md, behavior 2): the images of its description, uploaded as they are
// added, and the request that creates the tracking issue and starts the task.
import { mutationOptions, type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { get, Ok, ONCE, repoApi, send, sendFile } from "./client.ts";
import { keys } from "./keys.ts";

/** `GET /api/repos/:owner/:repo/uploads`: whether this relay stores images, and which. */
export const UploadLimits = z.looseObject({ enabled: z.boolean(), maxBytes: z.number(), types: z.array(z.string()) });
export type UploadLimits = z.infer<typeof UploadLimits>;

export const uploadLimitsQuery = (repo: string) =>
	queryOptions({ queryKey: keys.repo(repo).uploads(), queryFn: ({ signal }) => get(repoApi(repo, "uploads"), UploadLimits, signal), ...ONCE, staleTime: Number.POSITIVE_INFINITY });

const Uploaded = z.looseObject({ id: z.string(), url: z.string() });

/** Stores an image. It changes nothing on screen until a task names it. */
export const uploadMutation = (repo: string) => mutationOptions({ mutationFn: (file: Blob) => sendFile(repoApi(repo, "uploads"), Uploaded, file) });

/** `started` is false when the tracking issue is there but its first run couldn't be started. */
const Created = Ok.extend({ issue: z.number(), started: z.boolean() });

export const createTaskMutation = (client: QueryClient, repo: string) =>
	mutationOptions({
		mutationFn: (task: { title: string; description: string }) => send("POST", repoApi(repo, "tasks"), Created, task),
		onSuccess: () => Promise.all([keys.repo(repo).tasks(), keys.tasks.all()].map((queryKey) => client.invalidateQueries({ queryKey, exact: true }))),
	});

export const useUpload = (repo: string) => useMutation(uploadMutation(repo));
export const useCreateTask = (repo: string) => useMutation(createTaskMutation(useQueryClient(), repo));
