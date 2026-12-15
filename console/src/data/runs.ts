// `GET /api/repos/:owner/:repo/runs`: the repository's factory workflow runs.
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { get, POLLED, repoApi } from "./client.ts";
import { keys } from "./keys.ts";

export const RunRow = z.looseObject({
	id: z.number(),
	url: z.string(),
	status: z.enum(["queued", "running", "success", "failed", "cancelled", "skipped"]),
	issue: z.number().nullable(),
	event: z.string(),
	stage: z.string().nullable(),
	startedAt: z.string(),
	durationSec: z.number(),
});
export type RunRow = z.infer<typeof RunRow>;

export const RunList = z.looseObject({ runs: z.array(RunRow) });
export type RunList = z.infer<typeof RunList>;

export const runsQuery = (repo: string) =>
	queryOptions({ queryKey: keys.repo(repo).runs(), queryFn: ({ signal }) => get(repoApi(repo, "runs"), RunList, signal), ...POLLED });
