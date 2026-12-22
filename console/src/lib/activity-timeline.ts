// A task's timeline (specs/observability.md, behavior 9): its activity oldest first. Pure, so it is
// tested without a browser.
import type { PaginationStrategy } from "./data-table/transport";

/** Where a page starts: after `cursor` (epoch ms), or at the task's first row. */
export interface TimelinePage {
	cursor: number | null;
}

/** Pages forward in time from the first row. There is nothing before it, so no previous page. */
export function oldestFirstPagination(): PaginationStrategy<TimelinePage> {
	return {
		pageParamKeys: ["cursor", "direction"],
		getInitialPageParam: () => ({ cursor: null }),
		getNextPageParam: (last) => (last.nextCursor == null ? null : { cursor: Number(last.nextCursor) }),
		getPreviousPageParam: () => null,
		applyPageParam: (search, { cursor }) => ({ ...search, cursor: cursor === null ? null : new Date(cursor), direction: "next" }),
	};
}

/** How long a timeline stays live after its task stops running: the run's last rows (`run.finished`) come just after. */
export const LIVE_TAIL_MS = 60_000;
