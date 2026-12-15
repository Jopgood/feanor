import * as React from "react";
import type { ActivityRow, FilterState } from "@/lib/activity-schema";
import { useFilterState } from "@/lib/store/hooks/useFilterState";

/** When Live was turned on (`since`), and the first row from before it (`row`, where the marker goes). */
export function useLiveMarker(rows: ActivityRow[]) {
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
