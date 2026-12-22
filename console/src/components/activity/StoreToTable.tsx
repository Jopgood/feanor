import * as React from "react";
import { useDataTable } from "@/components/data-table/data-table-provider";
import type { ActivityRow, FilterState } from "@/lib/activity-schema";
import { sameFilter } from "@/lib/activity-query";
import { isActive } from "@/lib/filters";
import { useFilterState } from "@/lib/store/hooks/useFilterState";

/**
 * The other half of the blocks' DataTableStoreSync, which sends the table's filters to the store:
 * filters set in the store (the back button, a shared link, "Filter to this task", the empty state's
 * buttons) go to the table's columns. Rendered in a slot, inside the table's provider.
 */
export function StoreToTable() {
	const { table, filterFields } = useDataTable<ActivityRow, unknown>();
	const state = useFilterState<FilterState>();
	React.useEffect(() => {
		for (const f of filterFields) {
			const key = String(f.value);
			const column = table.getColumn(key);
			const want = state[key as keyof FilterState]; // filter fields are keys of the filter state
			if (column && !sameFilter(want, column.getFilterValue())) column.setFilterValue(isActive(want) ? want : undefined);
		}
		// Only a store change: the table's own changes reach the store first, through DataTableStoreSync.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [state]);
	return null;
}
