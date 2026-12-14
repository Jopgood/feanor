// The Activity view (specs/observability.md, behavior 8), for one repository or for all of them:
// facet filters with counts, the command-style search, the time range, the timeline chart with
// drag to zoom, the infinite table, the row sheet with its links, and the empty state. The filters
// live in the address (activity-store.ts); Live or Refresh every is one control at the top right.
// The parts are in components/activity/.
import * as React from "react";
import { ActivityTable } from "@/components/activity/ActivityTable";
import { type FilterState, filterSchema, LOCAL_KEYS } from "@/lib/activity-schema";
import { browserHash, createHashStore } from "@/lib/activity-store";
import { DataTableStoreProvider } from "@/lib/store/provider/DataTableStoreProvider";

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
