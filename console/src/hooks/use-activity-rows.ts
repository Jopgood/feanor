import * as React from "react";
import type { ActivityRow } from "@/lib/activity-schema";
import { getMetaPage, type InfiniteQueryResponse } from "@/lib/data-table";

type Pages = { pages: InfiniteQueryResponse<ActivityRow[], unknown>[]; pageParams: unknown[] } | undefined;

/**
 * The loaded rows, the page's meta (facets, chart, counts), and the row counts for the footer.
 * Live adds pages above the one that was counted, so their rows are added to the counts; they
 * match the filters, so they add to the unfiltered total only when no filter is on.
 */
export function useActivityRows(data: Pages, filtersOn: boolean) {
	const rows = React.useMemo(() => data?.pages.flatMap((p) => p.data ?? []) ?? [], [data?.pages]);
	const metaPage = getMetaPage(data);
	const meta = metaPage?.meta;
	const prepended = React.useMemo(() => {
		const pages = data?.pages ?? [];
		const counted = metaPage ? pages.indexOf(metaPage) : -1;
		return pages.slice(0, Math.max(counted, 0)).reduce((n, p) => n + (p.data?.length ?? 0), 0);
	}, [data?.pages, metaPage]);
	const totalRows = meta?.totalRowCount === undefined ? undefined : meta.totalRowCount + (filtersOn ? 0 : prepended);
	const filterRows = meta?.filterRowCount === undefined ? undefined : meta.filterRowCount + prepended;
	return { rows, meta, totalRows, filterRows };
}
