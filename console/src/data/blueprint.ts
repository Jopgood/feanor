// `GET /api/repos/:owner/:repo/blueprint` and `/automations`: the repository's factory definition.
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { get, POLLED, repoApi } from "./client.ts";
import { keys } from "./keys.ts";

export const Blueprint = z.looseObject({
	name: z.string(),
	start: z.string(),
	defaultWorker: z.string(),
	stages: z.array(
		z.looseObject({
			name: z.string(),
			worker: z.string(),
			inputs: z.string(),
			outputs: z.string(),
			routes: z.array(z.looseObject({ stage: z.string(), when: z.string() })),
			instructions: z.string(),
		}),
	),
	workers: z.array(z.looseObject({ name: z.string(), model: z.string().nullable(), description: z.string(), instructions: z.string() })),
});
export type Blueprint = z.infer<typeof Blueprint>;

export const Automation = z.looseObject({
	id: z.string(),
	name: z.string(),
	provider: z.string().nullable(),
	event: z.string().nullable(),
	enabled: z.boolean(),
	description: z.string(),
});
export type Automation = z.infer<typeof Automation>;

export const AutomationList = z.looseObject({ automations: z.array(Automation) });
export type AutomationList = z.infer<typeof AutomationList>;

export const blueprintQuery = (repo: string) =>
	queryOptions({ queryKey: keys.repo(repo).blueprint(), queryFn: ({ signal }) => get(repoApi(repo, "blueprint"), Blueprint, signal), ...POLLED });

export const automationsQuery = (repo: string) =>
	queryOptions({ queryKey: keys.repo(repo).automations(), queryFn: ({ signal }) => get(repoApi(repo, "automations"), AutomationList, signal), ...POLLED });
