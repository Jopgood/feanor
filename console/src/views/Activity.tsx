// The Activity view (specs/observability.md, behavior 8), for one repository or for all of them:
// facet filters with counts, the command-style search, the time range, the timeline chart with
// drag to zoom, the infinite table, the row sheet with its links, and the empty state. The filters
// live in the address (activity-store.ts); Live or Refresh every is one control at the top right.
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ExternalLink, Filter, Timer, TriangleAlert } from "lucide-react";
import * as React from "react";
import { TimelineChart, type TimelineChartSeries } from "@/components/data-table/data-table-chart/timeline-chart";
import { DataTableFilterCommand } from "@/components/data-table/data-table-filter-command";
import { DataTableInfinite } from "@/components/data-table/data-table-infinite";
import { useDataTable } from "@/components/data-table/data-table-provider";
import { DataTableRefreshButton } from "@/components/data-table/data-table-refresh-button";
import { LiveButton } from "@/components/data-table/data-table-live/live-button";
import { LiveRow } from "@/components/data-table/data-table-live/live-row";
import { DataTableSheetDetails } from "@/components/data-table/data-table-sheet/data-table-sheet-details";
import { MemoizedDataTableSheetContent } from "@/components/data-table/data-table-sheet/data-table-sheet-content";
import type { DataTableFilterField, DatePreset, SheetField } from "@/components/data-table/types";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { get, type PullRequestView } from "@/lib/api";
import { choiceLabel, LIVE_MS, readChoice, REFRESH_EVERY, REFRESH_KEY, refreshMs, type RefreshChoice } from "@/lib/activity-refresh";
import { type ActivityRow, type FilterState, filterSchema, LEVELS, levelRowClassName, LOCAL_KEYS, STATE_KEYS, tableSchema } from "@/lib/activity-schema";
import { browserHash, createHashStore, formatQuery, sameFilter, schemaDefaults } from "@/lib/activity-store";
import {
	applyFacets,
	autoParser,
	createDataTableQueryOptions,
	DataTableFetchError,
	getFacetedMinMaxValues,
	getFacetedUniqueValues,
	getMetaPage,
	refreshDataTableQuery,
	timestampCursorPagination,
} from "@/lib/data-table";
import { isActive } from "@/lib/filters";
import { formatHash, repoApi } from "@/lib/route";
import { useFilterActions } from "@/lib/store/hooks/useFilterActions";
import { useFilterState } from "@/lib/store/hooks/useFilterState";
import { DataTableStoreProvider } from "@/lib/store/provider/DataTableStoreProvider";
import { applyRenderers, generateColumns, generateFilterFields, generateSheetFields, getDefaultColumnVisibility } from "@/lib/table-schema";
import { cn } from "@/lib/utils";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** The repository's short name, `owner/name` → `name`. */
const short = (repo: string) => repo.split("/")[1] ?? repo;

/** The Task column: `repo#issue`, with the integration's ID when there is one. */
function TaskCell({ row, scoped }: { row: ActivityRow; scoped: boolean }) {
	const ref = row.links?.task?.label ?? row.external_ref;
	const issue = row.repo && row.issue ? (scoped ? `#${row.issue}` : `${short(row.repo)}#${row.issue}`) : null;
	if (!issue && !ref) return <span className="text-muted-foreground">-</span>;
	return (
		<span className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
			{issue && <span className="truncate">{issue}</span>}
			{ref && ref !== `${row.repo}#${row.issue}` && <span className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">{ref}</span>}
		</span>
	);
}

/** The sheet's time: the browser's time zone, and UTC under it. */
function TimeSheet({ row }: { row: ActivityRow }) {
	const at = row.at instanceof Date ? row.at : new Date(row.at);
	return (
		<span className="flex flex-col items-end font-mono text-xs">
			<span>{at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}</span>
			<span className="text-muted-foreground">{at.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC")}</span>
		</span>
	);
}

/** The time range's presets, from now: the last 15 minutes, hour, 24 hours and 7 days. */
function timePresets(now: number): DatePreset[] {
	return [
		{ label: "Last 15 minutes", from: new Date(now - 15 * MIN), to: new Date(now), shortcut: "q" },
		{ label: "Last hour", from: new Date(now - HOUR), to: new Date(now), shortcut: "h" },
		{ label: "Last 24 hours", from: new Date(now - DAY), to: new Date(now), shortcut: "d" },
		{ label: "Last 7 days", from: new Date(now - 7 * DAY), to: new Date(now), shortcut: "w" },
	];
}

const SERIES: TimelineChartSeries[] = [
	{ key: "error", label: "Error", color: "var(--error)" },
	{ key: "warn", label: "Warn", color: "var(--warning)" },
	{ key: "info", label: "Info", color: "var(--info)" },
	{ key: "debug", label: "Debug", color: "var(--muted-foreground)" },
];
// The chart stacks the levels in the order the schema lists them.
if (SERIES.length !== LEVELS.length) throw new Error("every level needs a chart series");

/** The filter state with every filter cleared; the local keys (Live) are left alone. */
const CLEARED: Partial<FilterState> = Object.fromEntries(
	Object.entries(schemaDefaults(filterSchema.definition)).filter(([k]) => !(LOCAL_KEYS as readonly string[]).includes(k)),
);

/** The table for one repository (`repo`), or for every repository the session sees. */
function useActivityTable(repo: string | null) {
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

/** The Activity view. `repo` is one repository, or null for all of them; `repos` spells them as the API does. */
export function Activity({ repo, repos }: { repo: string | null; repos: readonly string[] }) {
	const adapter = React.useMemo(
		() => createHashStore<FilterState>(filterSchema.definition, { id: "activity", location: browserHash(), local: LOCAL_KEYS }),
		[],
	);
	React.useEffect(() => () => adapter.destroy(), [adapter]);
	return (
		<DataTableStoreProvider adapter={adapter}>
			<ActivityTable repo={repo} repos={repos} />
		</DataTableStoreProvider>
	);
}

/** Rows newer than the moment Live was turned on, and the first row from before it (the marker's place). */
function useLiveMarker(rows: ActivityRow[]) {
	const live = useFilterState<FilterState, boolean>((s) => s.live === true);
	// State adjusted during render, as the block's useLiveMode does, so no frame shows the old mode.
	const [since, setSince] = React.useState<number | undefined>(() => (live ? Date.now() : undefined));
	const [wasLive, setWasLive] = React.useState(live);
	if (wasLive !== live) {
		setWasLive(live);
		setSince(live ? Date.now() : undefined);
	}
	const row = React.useMemo(() => (live && since ? rows.find((r) => r.at.getTime() <= since) : undefined), [live, rows, since]);
	return { since, row };
}

function ActivityTable({ repo, repos }: { repo: string | null; repos: readonly string[] }) {
	const search = useFilterState<FilterState>();
	const queryClient = useQueryClient();
	const table = useActivityTable(repo);
	const query = useInfiniteQuery(table.options(search));
	const { data, isFetching, isLoading, fetchNextPage, hasNextPage, fetchPreviousPage } = query;

	// Not the bare `refetch`: after Live, the first page param is a `prev` cursor.
	const refresh = React.useCallback(() => refreshDataTableQuery(queryClient, table.options(search)), [queryClient, table, search]);

	const rows = React.useMemo(() => data?.pages.flatMap((p) => p.data ?? []) ?? [], [data?.pages]);
	const live = useLiveMarker(rows);
	const metaPage = getMetaPage(data);
	const meta = metaPage?.meta;
	const facets = meta?.facets;
	// Live adds pages above the one that was counted: add their rows to the counts.
	const prepended = React.useMemo(() => {
		const pages = data?.pages ?? [];
		const counted = metaPage ? pages.indexOf(metaPage) : -1;
		return pages.slice(0, Math.max(counted, 0)).reduce((n, p) => n + (p.data?.length ?? 0), 0);
	}, [data?.pages, metaPage]);

	const [now, setNow] = React.useState(Date.now);
	React.useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), MIN);
		return () => clearInterval(id);
	}, []);
	const filterFields = React.useMemo(
		() =>
			applyFacets(table.filterFields, facets).map((f): DataTableFilterField<ActivityRow> => (f.type === "timerange" ? { ...f, presets: timePresets(now) } : f)),
		[table.filterFields, facets, now],
	);

	const columnFilters = Object.entries(search)
		.filter(([key, value]) => !STATE_KEYS.has(key) && isActive(value))
		.map(([id, value]) => ({ id, value }));

	// Live's rows match the filters, so they add to the unfiltered total only when no filter is on.
	const totalRows = meta?.totalRowCount === undefined ? undefined : meta.totalRowCount + (columnFilters.length === 0 ? prepended : 0);
	const filterRows = meta?.filterRowCount === undefined ? undefined : meta.filterRowCount + prepended;

	const getRowClassName = React.useCallback(
		(row: { original: ActivityRow }) => cn(levelRowClassName(row.original.level), live.since !== undefined && row.original.at.getTime() <= live.since && "opacity-50"),
		[live.since],
	);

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
			commandSlot={<DataTableFilterCommand schema={filterSchema.definition} tableId={`activity-${repo ?? "all"}`} />}
			emptySlot={query.error ? <ActivityError error={query.error} retry={refresh} /> : !isLoading && <ActivityEmpty now={now} />}
			sheetSlot={
				<SheetSlot
					fields={table.sheetFields}
					scoped={repo !== null}
					repos={repos}
					metadata={{ totalRows: totalRows ?? 0, filterRows: filterRows ?? 0, totalRowsFetched: rows.length }}
				/>
			}
			tableId={`activity-${repo ?? "all"}`}
		/>
	);
}

/**
 * Live or Refresh every, as one control: the refresh button, the Live button, and a menu for the
 * choice. Live polls for newer rows every 5 seconds; Refresh every reloads the view from the top.
 * Both pause while the tab is hidden, and the choice is kept for the next visit.
 */
function RefreshControl({ refresh, fetchPreviousPage }: { refresh: () => void; fetchPreviousPage: () => Promise<unknown> }) {
	const live = useFilterState<FilterState, boolean>((s) => s.live === true);
	const { setFilters } = useFilterActions<FilterState>();
	const [choice, setChoice] = React.useState<RefreshChoice>(() => readChoice(localStorage.getItem(REFRESH_KEY)));
	const keep = (c: RefreshChoice) => {
		setChoice(c);
		localStorage.setItem(REFRESH_KEY, c);
	};

	// Live chosen last time: turn it on, unless the address asks for a time range, which Live clears.
	const started = React.useRef(false);
	React.useEffect(() => {
		if (started.current) return;
		started.current = true;
		if (choice === "live" && !live && !adapterHasRange()) setFilters({ live: true });
	}, [choice, live, setFilters]);

	// The Live button, or a time range or sort that turns Live off, moves the choice with it.
	const wasLive = React.useRef(live);
	React.useEffect(() => {
		if (wasLive.current === live) return;
		wasLive.current = live;
		if (live) keep("live");
		else if (choice === "live") keep("off");
	}, [live, choice]);

	// Refresh every: reload on the interval while the tab is shown.
	const every = live ? null : refreshMs(choice);
	React.useEffect(() => {
		if (!every) return;
		const id = setInterval(() => {
			if (!document.hidden) refresh();
		}, every);
		return () => clearInterval(id);
	}, [every, refresh]);

	const pick = (value: string) => {
		const c = readChoice(value);
		if (c === "live") setFilters({ live: true, at: undefined, sort: undefined });
		else if (live) setFilters({ live: false });
		keep(c);
	};

	return (
		<div className="flex items-center gap-2">
			<StoreToTable />
			<DataTableRefreshButton onClick={refresh} />
			<div className="flex items-center">
				<LiveButton fetchPreviousPage={fetchPreviousPage} columnId="at" />
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="outline" className="ml-1 gap-1 px-2 shadow-none" aria-label="Live or Refresh every">
							<Timer className="size-4" />
							<span className="hidden text-xs sm:inline">{live ? `Every ${LIVE_MS / 1000}s` : choiceLabel(choice)}</span>
							<ChevronDown className="size-3" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="min-w-52">
						<DropdownMenuRadioGroup value={live ? "live" : choice === "live" ? "off" : choice} onValueChange={pick}>
							<DropdownMenuRadioItem value="live">Live, every {LIVE_MS / 1000} seconds</DropdownMenuRadioItem>
							<DropdownMenuSeparator />
							<DropdownMenuLabel className="text-xs text-muted-foreground">Refresh every</DropdownMenuLabel>
							{REFRESH_EVERY.map((r) => (
								<DropdownMenuRadioItem key={r.value} value={r.value}>
									{r.label}
								</DropdownMenuRadioItem>
							))}
							<DropdownMenuRadioItem value="off">Off</DropdownMenuRadioItem>
						</DropdownMenuRadioGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</div>
	);
}

/**
 * The other half of the blocks' DataTableStoreSync, which sends the table's filters to the store:
 * filters set in the store (the back button, a shared link, "Show this task", the empty state's
 * buttons) go to the table's columns. Rendered in a slot, inside the table's provider.
 */
function StoreToTable() {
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

/** Whether the address has a time range, read before the store's first render settles. */
function adapterHasRange(): boolean {
	return /(?:\?|&)at=/.test(window.location.hash);
}

/** When nothing matches: say so, with one click to widen the time range or clear the filters. */
function ActivityEmpty({ now }: { now: number }) {
	const at = useFilterState<FilterState, (Date | null)[]>((s) => s.at);
	const filtered = useFilterState<FilterState, boolean>((s) => Object.entries(s).some(([k, v]) => !STATE_KEYS.has(k) && k !== "at" && isActive(v)));
	const { setFilters } = useFilterActions<FilterState>();
	const [from, to] = at.length === 2 && at[0] && at[1] ? [at[0], at[1]] : [];
	const span = from && to ? to.getTime() - from.getTime() : null;
	const recent = to !== undefined && Math.abs(now - to.getTime()) < 2 * MIN;
	const named = span !== null && recent ? PRESET_NAMES.find((p) => Math.abs(p.ms - span) < MIN)?.name : undefined;
	const title = !from || !to ? "No activity matches these filters" : named ? `No activity in the last ${named}` : "No activity in this time range";
	const wider = span !== null && span < 7 * DAY ? { label: "Last 7 days", at: [new Date(now - 7 * DAY), new Date(now)] } : null;
	return (
		<Empty className="border-0 py-10">
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<Filter />
				</EmptyMedia>
				<EmptyTitle>{title}</EmptyTitle>
				<EmptyDescription>
					{filtered ? "Some filters are on. Widen the time range or clear them to see more." : "Widen the time range to see older activity."}
				</EmptyDescription>
			</EmptyHeader>
			<EmptyContent className="flex-row justify-center gap-2">
				{wider && (
					<Button variant="outline" size="sm" onClick={() => setFilters({ at: wider.at, live: false })}>
						{wider.label}
					</Button>
				)}
				{from && !wider && (
					<Button variant="outline" size="sm" onClick={() => setFilters({ at: [] })}>
						Any time
					</Button>
				)}
				{(filtered || from) && (
					<Button size="sm" onClick={() => setFilters(CLEARED)}>
						Clear filters
					</Button>
				)}
			</EmptyContent>
		</Empty>
	);
}

/** When `/api/activity` fails: say so, rather than showing an empty log. */
function ActivityError({ error, retry }: { error: Error; retry: () => void }) {
	return (
		<Empty className="border-0 py-10">
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<TriangleAlert />
				</EmptyMedia>
				<EmptyTitle>Couldn't load the activity</EmptyTitle>
				<EmptyDescription>{error instanceof DataTableFetchError && error.status ? `The console API answered ${error.status}.` : "Can't reach the console API."}</EmptyDescription>
			</EmptyHeader>
			<EmptyContent>
				<Button variant="outline" size="sm" onClick={retry}>
					Try again
				</Button>
			</EmptyContent>
		</Empty>
	);
}

const PRESET_NAMES = [
	{ ms: 15 * MIN, name: "15 minutes" },
	{ ms: HOUR, name: "hour" },
	{ ms: DAY, name: "24 hours" },
	{ ms: 7 * DAY, name: "7 days" },
];

/** The row sheet: every field, then the row's links and "Show this task". */
function SheetSlot({
	fields,
	scoped,
	repos,
	metadata,
}: {
	fields: SheetField<ActivityRow>[];
	scoped: boolean;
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
			<MemoizedDataTableSheetContent table={table} data={row} filterFields={filterFields} fields={fields} metadata={metadata} />
			{row && <RowLinks row={row} scoped={scoped} repos={repos} />}
		</DataTableSheetDetails>
	);
}

/** An integration's name for a label: `linear` → "Linear". */
const integrationName = (name: string | null | undefined) => (name ? name[0]?.toUpperCase() + name.slice(1) : "its integration");

/** The Actions run, the tracking issue, the pull request and the task in its integration, and "Show this task". */
function RowLinks({ row, scoped, repos }: { row: ActivityRow; scoped: boolean; repos: readonly string[] }) {
	const { setFilters } = useFilterActions<FilterState>();
	// The API's spelling of the row's repository (rows store it lowercased).
	const repo = row.repo ? (repos.find((r) => r.toLowerCase() === row.repo.toLowerCase()) ?? null) : null;
	const issue = row.issue ?? null;
	const pr = useQuery({
		queryKey: ["activity-pr", repo, issue],
		queryFn: () => get<PullRequestView>(repoApi(repo ?? "", "tasks", issue ?? 0, "pr")),
		enabled: repo !== null && issue !== null,
		staleTime: 5 * MIN,
		// No pull request link is the answer when GitHub can't say; asking again won't change it.
		retry: false,
	});
	const links = row.links;
	const task = links?.task;
	const items: { label: string; value: string; href: string | null }[] = [];
	if (links?.run) items.push({ label: "Actions run", value: row.run_id ?? "", href: links.run });
	if (links?.issue && repo && issue) items.push({ label: "Tracking issue", value: `${repo}#${issue}`, href: links.issue });
	if (pr.data?.pr) items.push({ label: "Pull request", value: `#${pr.data.pr.number} ${pr.data.pr.title}`, href: pr.data.pr.url });
	// GitHub's own task is its tracking issue, listed above.
	if (task && task.url !== links?.issue) items.push({ label: `Task in ${integrationName(row.integration)}`, value: task.label, href: task.url });
	if (repo && issue) items.push({ label: "Task in the console", value: `#${issue}`, href: formatHash({ kind: "repo", repo, view: "tasks", issue, query: "" }) });

	return (
		<div className="mt-4 space-y-3 border-t pt-4">
			<p className="text-sm font-medium">Links</p>
			{items.length === 0 ? (
				<p className="text-sm text-muted-foreground">This row isn't tied to a task yet.</p>
			) : (
				<dl className="space-y-2 text-sm">
					{items.map((i) => (
						<div key={i.label} className="flex items-center justify-between gap-4">
							<dt className="shrink-0 text-muted-foreground">{i.label}</dt>
							<dd className="min-w-0 truncate font-mono text-xs">
								{i.href ? (
									<a className="inline-flex items-center gap-1 text-link hover:underline" href={i.href} {...(i.href.startsWith("#") ? {} : { target: "_blank", rel: "noreferrer" })}>
										<span className="truncate">{i.value}</span>
										{!i.href.startsWith("#") && <ExternalLink className="size-3 shrink-0" />}
									</a>
								) : (
									i.value
								)}
							</dd>
						</div>
					))}
				</dl>
			)}
			{issue !== null && row.repo && (
				<Button
					variant="outline"
					size="sm"
					className="w-full"
					onClick={() => setFilters({ ...CLEARED, issue, ...(scoped ? {} : { repo: [row.repo] }), live: false })}
				>
					<Filter className="size-4" /> Show this task
				</Button>
			)}
		</div>
	);
}
