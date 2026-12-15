// `GET /api/repos`: the repositories the session can see, for the switcher and every route.
import { queryOptions, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { type ApiFailure, failure, get, POLLED } from "./client.ts";
import { keys } from "./keys.ts";

export const RepoList = z.looseObject({ repos: z.array(z.string()) });
export type RepoList = z.infer<typeof RepoList>;

export const reposQuery = () => queryOptions({ queryKey: keys.repos(), queryFn: ({ signal }) => get("/api/repos", RepoList, signal), ...POLLED });

export interface Repos {
	/** The repositories the session can see, as the API spells them; null until the list loads. */
	repos: string[] | null;
	/** The list's own failure, for the routes' banner. */
	error: ApiFailure | null;
	refresh: () => Promise<unknown>;
}

/** The visible repositories: one query, shared by the shell and every route. */
export function useRepos(): Repos {
	const q = useQuery(reposQuery());
	return { repos: q.data?.repos ?? null, error: failure(q.error), refresh: q.refetch };
}
