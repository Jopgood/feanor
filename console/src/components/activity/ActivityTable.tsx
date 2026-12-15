import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { TimelineChart } from "@/components/data-table/data-table-chart/timeline-chart";
import { DataTableFilterCommand } from "@/components/data-table/data-table-filter-command";
import { DataTableInfinite } from "@/components/data-table/data-table-infinite";
import { LiveRow } from "@/components/data-table/data-table-live/live-row";
import type { DataTableFilterField } from "@/components/data-table/types";
import { useActivityRows } from "@/hooks/use-activity-rows";
import { useActivityTable } from "@/hooks/use-activity-table";
import { useLiveMarker } from "@/hooks/use-live-marker";
import { useNow } from "@/hooks/use-now";
import { type ActivityRow, type FilterState, filterSchema, levelRowClassName, STATE_KEYS } from "@/lib/activity-schema";
import { timePresets } from "@/lib/activity-time";
import { applyFacets, getFacetedMinMaxValues, getFacetedUniqueValues, refreshDataTableQuery } from "@/lib/data-table";
import { isActive } from "@/lib/filters";
import { useFilterState } from "@/lib/store/hooks/useFilterState";
import { cn } from "@/lib/utils";
import { ActivityEmpty } from "./ActivityEmpty";
import { ActivityError } from "./ActivityError";
import { ActivitySheet } from "./ActivitySheet";
import { SERIES } from "./constants";
import { RefreshControl } from "./RefreshControl";

/** The table, chart, filters and sheet, over the rows that match the filters in the store. */
export function ActivityTable({ repo, repos }: { repo: string | null; repos: readonly string[] }) {
	const search = useFilterState<FilterState>();
	const queryClient = useQueryClient();
	const table = useActivityTable(repo);
	const query = useInfiniteQuery(table.options(search));
	const { data, isFetching, isLoading, fetchNextPage, hasNextPage, fetchPreviousPage } = query;

	// Not the bare `refetch`: after Live, the first page param is a `prev` cursor.
	const refresh = React.useCallback(() => refreshDataTableQuery(queryClient, table.options(search)), [queryClient, table, search]);

	const columnFilters = Object.entries(search)
		.filter(([key, value]) => !STATE_KEYS.has(key) && isActive(value))
		.map(([id, value]) => ({ id, value }));
	const { rows, meta, totalRows, filterRows } = useActivityRows(data, columnFilters.length > 0);
	const live = useLiveMarker(rows);
	const facets = meta?.facets;

	const now = useNow();
	const filterFields = React.useMemo(
		() =>
			applyFacets(table.filterFields, facets).map((f): DataTableFilterField<ActivityRow> => (f.type === "timerange" ? { ...f, presets: timePresets(now) } : f)),
		[table.filterFields, facets, now],
	);

	const getRowClassName = React.useCallback(
		(row: { original: ActivityRow }) => cn(levelRowClassName(row.original.level), live.since !== undefined && row.original.at.getTime() <= live.since && "opacity-50"),
		[live.since],
	);

	// Both Activity views share one layout, filter panel and search history (specs/console-state.md, behavior 22).
	const tableId = "activity";
	return (
		<DataTableInfinite
			className="h-full"
			columns={table.columns}
			data={rows}
			totalRows={totalRows}
			filterRows={filterRows}
			totalRowsFetched={rows.length}
			defaultColumnFilters={columnFilters}
			defaultRowSelection={search.uuid ? { [search.uuid]: true } : undefined}
			defaultColumnVisibility={table.visibility}
			filterFields={filterFields}
			isFetching={isFetching}
			isLoading={isLoading}
			fetchNextPage={fetchNextPage}
			hasNextPage={hasNextPage}
			fetchPreviousPage={fetchPreviousPage}
			getRowId={(row) => row.id}
			getRowClassName={getRowClassName}
			renderLiveRow={(props) => (live.since !== undefined && props?.row.original.id === live.row?.id ? <LiveRow /> : null)}
			getFacetedUniqueValues={getFacetedUniqueValues(facets)}
			getFacetedMinMaxValues={getFacetedMinMaxValues(facets)}
			chartSlot={<TimelineChart data={meta?.chartData ?? []} columnId="at" series={SERIES} className="-mb-2" />}
			toolbarActions={<RefreshControl refresh={refresh} fetchPreviousPage={fetchPreviousPage} />}
			commandSlot={<DataTableFilterCommand schema={filterSchema.definition} tableId={tableId} />}
			emptySlot={query.error ? <ActivityError error={query.error} retry={refresh} /> : !isLoading && <ActivityEmpty now={now} />}
			sheetSlot={
				<ActivitySheet
					fields={table.sheetFields}
					scoped={repo !== null}
					repos={repos}
					metadata={{ totalRows: totalRows ?? 0, filterRows: filterRows ?? 0, totalRowsFetched: rows.length }}
				/>
			}
			tableId={tableId}
		/>
	);
}
