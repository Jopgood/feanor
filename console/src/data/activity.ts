// `GET /api/activity`: the Activity table's pages, through the data-table block's query options.
// The block reads the response itself, so its transport gets the console's `fetch` from client.ts.
import { type ActivityRow, filterSchema, tableSchema } from "@/lib/activity-schema";
import { formatQuery } from "@/lib/activity-query";
import { autoParser, createDataTableQueryOptions, timestampCursorPagination } from "@/lib/data-table";
import { apiFetch } from "./client.ts";
import { keys } from "./keys.ts";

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
		// Plain JSON with ISO times; the same-origin fetch sends the console session's cookie.
		transport: { fetch: apiFetch, credentials: "same-origin", parseResponse: autoParser(tableSchema.toJSON()) },
	});
}
