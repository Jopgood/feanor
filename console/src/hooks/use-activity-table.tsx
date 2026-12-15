import * as React from "react";
import { TaskCell } from "@/components/activity/TaskCell";
import { TimeSheet } from "@/components/activity/TimeSheet";
import { activityQuery } from "@/data/activity";
import { type ActivityRow, tableSchema } from "@/lib/activity-schema";
import { applyRenderers, generateColumns, generateFilterFields, generateSheetFields, getDefaultColumnVisibility } from "@/lib/table-schema";

/**
 * The table for one repository (`repo`), or for every repository the session sees: its columns,
 * filter fields, sheet fields and default visibility from the schema, and the query options for
 * `GET /api/activity` (`src/data/activity.ts`).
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
			options: activityQuery(repo),
		};
	}, [repo]);
}
