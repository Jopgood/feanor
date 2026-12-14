import * as React from "react";
import { readChoice, REFRESH_KEY, refreshMs, type RefreshChoice } from "@/lib/activity-refresh";
import type { FilterState } from "@/lib/activity-schema";
import { useFilterActions } from "@/lib/store/hooks/useFilterActions";
import { useFilterState } from "@/lib/store/hooks/useFilterState";

/** Whether the address has a time range, read before the store's first render settles. */
function addressHasRange(): boolean {
	return /(?:\?|&)at=/.test(window.location.hash);
}

/**
 * Live or Refresh every, as one choice kept in `localStorage`. Live is the store's `live` filter and
 * polls for newer rows (the Live button does that); Refresh every calls `refresh` on its interval.
 * Both pause while the tab is hidden. Returns whether Live is on, the stored choice, and `pick` to
 * change it.
 */
export function useRefreshEvery(refresh: () => void) {
	const live = useFilterState<FilterState, boolean>((s) => s.live === true);
	const { setFilters } = useFilterActions<FilterState>();
	const [choice, setChoice] = React.useState<RefreshChoice>(() => readChoice(localStorage.getItem(REFRESH_KEY)));
	const keep = React.useCallback((c: RefreshChoice) => {
		setChoice(c);
		localStorage.setItem(REFRESH_KEY, c);
	}, []);

	// Live chosen last time: turn it on, unless the address asks for a time range, which Live clears.
	const started = React.useRef(false);
	React.useEffect(() => {
		if (started.current) return;
		started.current = true;
		if (choice === "live" && !live && !addressHasRange()) setFilters({ live: true });
	}, [choice, live, setFilters]);

	// The Live button, or a time range or sort that turns Live off, moves the choice with it.
	const wasLive = React.useRef(live);
	React.useEffect(() => {
		if (wasLive.current === live) return;
		wasLive.current = live;
		if (live) keep("live");
		else if (choice === "live") keep("off");
	}, [live, choice, keep]);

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

	return { live, choice, pick };
}
