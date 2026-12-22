// `GET /api/activity`: the Activity table's pages and a task's timeline, through the data-table
// block's query options. The block reads the response itself, so its transport gets the console's
// `fetch` from client.ts.
import { type ActivityRow, filterSchema, tableSchema } from "@/lib/activity-schema";
import { formatQuery } from "@/lib/activity-query";
import { oldestFirstPagination } from "@/lib/activity-timeline";
import { autoParser, createDataTableQueryOptions, timestampCursorPagination } from "@/lib/data-table";
import { apiFetch, POLLED } from "./client.ts";
import { keys } from "./keys.ts";

/** Plain JSON with ISO times; the same-origin fetch sends the console session's cookie. */
const transport = () => ({ fetch: apiFetch, credentials: "same-origin" as const, parseResponse: autoParser<ActivityRow[], unknown>(tableSchema.toJSON()) });

/** The query options for one repository's activity (`repo`), or every repository the session sees. */
export function activityQuery(repo: string | null) {
	const scoped = repo !== null;
	return createDataTableQueryOptions<ActivityRow[], unknown>({
		queryKeyPrefix: keys.activity(repo),
		apiEndpoint: "/api/activity",
		// The request keeps defaults, and one repository always asks for its own rows only.
		searchParamsSerializer: (search) => {
			const query = formatQuery(filterSchema.definition, scoped ? { ...search, repo: [repo] } : search, { defaults: true });
			return query ? `?${query}` : "";
		},
		// `/api/activity` skips facets and the chart for `_meta=false`.
		skipMetaOnPagination: true,
		pagination: timestampCursorPagination(),
		transport: transport(),
	});
}

/** The most rows `/api/activity` returns in one page. */
const MAX_PAGE = 200;

/**
 * The query options for one task's timeline: its rows oldest first, in the largest pages, so nearly
 * every task is one. The repository, issue and order are set here, whatever the address says.
 */
export function taskActivityQuery(repo: string, issue: number) {
	return createDataTableQueryOptions({
		queryKeyPrefix: keys.repo(repo).activity(issue),
		apiEndpoint: "/api/activity",
		searchParamsSerializer: (search) =>
			`?${formatQuery(filterSchema.definition, { ...search, repo: [repo], issue, sort: { id: "at", desc: false } })}&scope=task&size=${MAX_PAGE}`,
		skipMetaOnPagination: true,
		pagination: oldestFirstPagination(),
		transport: transport(),
		// A finished task's timeline is read again when it is opened, not kept for the table's five minutes.
		queryOptions: { staleTime: POLLED.staleTime },
	});
}
