import * as React from "react";
import { TaskCell } from "@/components/activity/TaskCell";
import { TimeSheet } from "@/components/activity/TimeSheet";
import { type ActivityRow, filterSchema, tableSchema } from "@/lib/activity-schema";
import { formatQuery } from "@/lib/activity-store";
import { autoParser, createDataTableQueryOptions, timestampCursorPagination } from "@/lib/data-table";
import { applyRenderers, generateColumns, generateFilterFields, generateSheetFields, getDefaultColumnVisibility } from "@/lib/table-schema";

/**
 * The table for one repository (`repo`), or for every repository the session sees: its columns,
 * filter fields, sheet fields and default visibility from the schema, and the query options for
 * `GET /api/activity`.
 */
export function useActivityTable(repo: string | null) {
	return React.useMemo(() => {
		const scoped = repo !== null;
		const definition = applyRenderers(tableSchema.definition, {
			issue: { cell: (_value, row) => <TaskCell row={row as ActivityRow} scoped={scoped} /> }, // the table's rows are ActivityRow
			at: { sheetComponent: (row) => <TimeSheet row={row as ActivityRow} /> }, // the same
		});
		const fields = generateFilterFields<ActivityRow>(definition);
		return {
			columns: generateColumns<ActivityRow>(definition),
			// One repository has no Repository facet.
			filterFields: scoped ? fields.filter((f) => f.value !== "repo") : fields,
			sheetFields: generateSheetFields<ActivityRow>(definition),
			visibility: getDefaultColumnVisibility(definition),
			options: createDataTableQueryOptions<ActivityRow[], unknown>({
				queryKeyPrefix: `activity:${repo ?? "all"}`,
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
				transport: { credentials: "same-origin", parseResponse: autoParser(tableSchema.toJSON()) },
			}),
		};
	}, [repo]);
}
