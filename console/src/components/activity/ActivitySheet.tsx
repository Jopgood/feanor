import * as React from "react";
import { useDataTable } from "@/components/data-table/data-table-provider";
import { DataTableSheetDetails } from "@/components/data-table/data-table-sheet/data-table-sheet-details";
import { MemoizedDataTableSheetContent } from "@/components/data-table/data-table-sheet/data-table-sheet-content";
import type { SheetField } from "@/components/data-table/types";
import type { ActivityRow } from "@/lib/activity-schema";
import { OpenTask, OpenTrace, RowLinks } from "./RowLinks";

/** The row sheet: "Open task" and "Open trace", every field of the selected row, then its links and "Filter to this task". */
export function ActivitySheet({
	fields,
	scoped,
	timeline = false,
	repos,
	metadata,
}: {
	fields: SheetField<ActivityRow>[];
	scoped: boolean;
	/** In a task's own timeline, which already shows only that task. */
	timeline?: boolean;
	repos: readonly string[];
	metadata: { totalRows: number; filterRows: number; totalRowsFetched: number };
}) {
	const { table, rowSelection, isLoading, filterFields } = useDataTable<ActivityRow, unknown>();
	const key = Object.keys(rowSelection)[0];
	const row = React.useMemo(() => {
		if (isLoading && !key) return undefined;
		return table.getCoreRowModel().flatRows.find((r) => r.id === key)?.original;
	}, [key, isLoading, table]);
	return (
		<DataTableSheetDetails title={row ? row.kind : undefined} titleClassName="font-mono">
			{row && !timeline && <OpenTask row={row} repos={repos} />}
			{row && <OpenTrace row={row} repos={repos} />}
			<MemoizedDataTableSheetContent table={table} data={row} filterFields={filterFields} fields={fields} metadata={metadata} />
			{row && <RowLinks row={row} scoped={scoped} timeline={timeline} repos={repos} />}
		</DataTableSheetDetails>
	);
}
