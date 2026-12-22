// The open watchdog flags, for the sidebar's badge. Apart from activity.ts, which brings the
// data-table blocks: the sidebar is in every page's bundle, and the blocks load with the views that use them.
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { get, POLLED } from "./client.ts";
import { keys } from "./keys.ts";

/** The most rows `/api/activity` returns in one page. */
const MAX_PAGE = 200;

/** `GET /api/activity?flag=open&_meta=false`: only what the badge counts. */
export const OpenFlags = z.looseObject({ data: z.array(z.looseObject({ id: z.string() })) });

/**
 * How many watchdog flags are open in one repository, or every one the session sees (`null`), polled
 * for the sidebar's badge: the rows its link shows. It counts the rows of one page (up to MAX_PAGE)
 * rather than ask for the counts, which read the whole log.
 */
export const openFlagsQuery = (repo: string | null) =>
	queryOptions({
		queryKey: keys.openFlags(repo),
		queryFn: ({ signal }) =>
			get(`/api/activity?flag=open&_meta=false&size=${MAX_PAGE}${repo === null ? "" : `&repo=${encodeURIComponent(repo)}`}`, OpenFlags, signal),
		select: (flags) => flags.data.length,
		...POLLED,
	});
