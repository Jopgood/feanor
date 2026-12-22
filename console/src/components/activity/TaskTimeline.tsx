// A task's Activity tab (specs/observability.md, behavior 9): the Activity view's table for one task,
// oldest first, with its watchdog flags highlighted. It is live while the task runs, whatever Live or
// Refresh every choice the Activity view keeps. Its filters are in the address, as the view's are.
import { useInfiniteQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import * as React from "react";
import { DataTableFilterCommand } from "@/components/data-table/data-table-filter-command";
import { DataTableInfinite } from "@/components/data-table/data-table-infinite";
import { DataTableRefreshButton } from "@/components/data-table/data-table-refresh-button";
import type { DataTableFilterField } from "@/components/data-table/types";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { useActivityRows } from "@/hooks/use-activity-rows";
import { useTimelineTable } from "@/hooks/use-activity-table";
import { useNow } from "@/hooks/use-now";
import { useTaskLive } from "@/hooks/use-task-live";
import { LIVE_MS } from "@/lib/activity-refresh";
import { type ActivityRow, type FilterState, FLAG_ROW, levelRowClassName, STATE_KEYS, timelineSchema } from "@/lib/activity-schema";
import { timePresets } from "@/lib/activity-time";
import { applyFacets, getFacetedMinMaxValues, getFacetedUniqueValues } from "@/lib/data-table";
import { isActive } from "@/lib/filters";
import { useNuqsAdapter } from "@/lib/store/adapters/nuqs";
import { useFilterState } from "@/lib/store/hooks/useFilterState";
import { DataTableStoreProvider } from "@/lib/store/provider/DataTableStoreProvider";
import { ActivityEmpty } from "./ActivityEmpty";
import { ActivityError } from "./ActivityError";
import { ActivitySheet } from "./ActivitySheet";
import { StoreToTable } from "./StoreToTable";

interface TaskTimelineProps {
	/** The repository, as the API spells it. */
	repo: string;
	issue: number;
	running: boolean;
}

export function TaskTimeline(props: TaskTimelineProps) {
	const adapter = useNuqsAdapter<FilterState>(timelineSchema, { id: "task-activity", history: "replace" });
	return (
		<DataTableStoreProvider adapter={adapter}>
			<Timeline {...props} />
		</DataTableStoreProvider>
	);
}

const rowClassName = ({ original }: { original: ActivityRow }) => (original.kind === "watchdog.flagged" ? FLAG_ROW : levelRowClassName(original.level));

function Timeline({ repo, issue, running }: TaskTimelineProps) {
	const search = useFilterState<FilterState>();
	const table = useTimelineTable(repo, issue);
	const live = useTaskLive(running);
	// Every poll reads the task's rows again from the first, so a flag that was cleared shows it.
	const query = useInfiniteQuery({ ...table.options(search), refetchInterval: live ? LIVE_MS : false, refetchIntervalInBackground: false });
	const { data, isLoading, isFetching, isFetchingNextPage, isPlaceholderData, hasNextPage, fetchNextPage, refetch } = query;

	// New rows come last, so a live timeline keeps its last page loaded.
	React.useEffect(() => {
		if (live && hasNextPage && !isFetching) void fetchNextPage();
	}, [live, hasNextPage, isFetching, fetchNextPage]);

	const columnFilters = Object.entries(search)
		.filter(([key, value]) => !STATE_KEYS.has(key) && isActive(value))
		.map(([id, value]) => ({ id, value }));
	const { rows, meta, totalRows, filterRows } = useActivityRows(data, columnFilters.length > 0);
	const facets = meta?.facets;
	const now = useNow();
	const filterFields = React.useMemo(
		() =>
			applyFacets(table.filterFields, facets).map((f): DataTableFilterField<ActivityRow> => (f.type === "timerange" ? { ...f, presets: timePresets(now) } : f)),
		[table.filterFields, facets, now],
	);
	const refresh = () => void refetch();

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
			// The tab is narrow, so the filter panel starts closed.
			defaultControlsOpen={false}
			filterFields={filterFields}
			// Not a live poll's refetch, which would flash the counts every few seconds.
			isFetching={isLoading || isFetchingNextPage || isPlaceholderData}
			isLoading={isLoading}
			fetchNextPage={fetchNextPage}
			hasNextPage={hasNextPage}
			getRowId={(row) => row.id}
			getRowClassName={rowClassName}
			getFacetedUniqueValues={getFacetedUniqueValues(facets)}
			getFacetedMinMaxValues={getFacetedMinMaxValues(facets)}
			toolbarActions={
				<>
					<StoreToTable />
					{running && (
						<Badge variant="outline" className="gap-1.5 border-info text-info">
							<span className="size-1.5 animate-pulse rounded-full bg-info motion-reduce:animate-none" />
							Live
						</Badge>
					)}
					<DataTableRefreshButton onClick={refresh} />
				</>
			}
			commandSlot={<DataTableFilterCommand schema={timelineSchema} tableId="task-activity" />}
			emptySlot={query.error ? <ActivityError error={query.error} retry={refresh} /> : !isLoading && (columnFilters.length > 0 ? <ActivityEmpty now={now} /> : <NoActivity />)}
			sheetSlot={
				<ActivitySheet
					fields={table.sheetFields}
					scoped
					timeline
					repos={[repo]}
					metadata={{ totalRows: totalRows ?? 0, filterRows: filterRows ?? 0, totalRowsFetched: rows.length }}
				/>
			}
			tableId="task-activity"
		/>
	);
}

/** A task with no rows: from before the log, or older than its retention. */
function NoActivity() {
	return (
		<Empty className="border-0 py-10">
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<History />
				</EmptyMedia>
				<EmptyTitle>No activity for this task</EmptyTitle>
				<EmptyDescription>Rows older than the log's retention are deleted.</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}
