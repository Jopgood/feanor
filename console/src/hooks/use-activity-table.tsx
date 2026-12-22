import * as React from "react";
import { TaskCell } from "@/components/activity/TaskCell";
import { TimeSheet } from "@/components/activity/TimeSheet";
import { activityQuery, taskActivityQuery } from "@/data/activity";
import { type ActivityRow, TASK_KEYS, tableSchema } from "@/lib/activity-schema";
import { applyRenderers, generateColumns, generateFilterFields, generateSheetFields, getDefaultColumnVisibility } from "@/lib/table-schema";

const sheetRenderers = { at: { sheetComponent: (row: unknown) => <TimeSheet row={row as ActivityRow} /> } }; // the table's rows are ActivityRow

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
			...sheetRenderers,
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

/** The table for one task's timeline: the same, without the fields every row shares (TASK_KEYS). */
export function useTimelineTable(repo: string, issue: number) {
	return React.useMemo(() => {
		const definition = applyRenderers(tableSchema.definition, sheetRenderers);
		const shared = Object.fromEntries(Object.entries(definition).filter(([key]) => !TASK_KEYS.has(key)));
		return {
			columns: generateColumns<ActivityRow>(shared),
			filterFields: generateFilterFields<ActivityRow>(shared),
			sheetFields: generateSheetFields<ActivityRow>(shared),
			visibility: getDefaultColumnVisibility(shared),
			options: taskActivityQuery(repo, issue),
		};
	}, [repo, issue]);
}
