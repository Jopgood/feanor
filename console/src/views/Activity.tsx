// The Activity view (specs/observability.md, behavior 8), for one repository or for all of them:
// facet filters with counts, the command-style search, the time range, the timeline chart with
// drag to zoom, the infinite table, the row sheet with its links, and the empty state. The filters
// and `live` live in the address's query through the data-table-nuqs adapter, replacing the history
// entry, so Back leaves the view rather than undoing a filter (specs/console-state.md, behavior 11).
// Live or Refresh every is one control at the top right. The parts are in components/activity/.
import { ActivityTable } from "@/components/activity/ActivityTable";
import { addressSchema, type FilterState } from "@/lib/activity-schema";
import { useNuqsAdapter } from "@/lib/store/adapters/nuqs";
import { DataTableStoreProvider } from "@/lib/store/provider/DataTableStoreProvider";

/** The Activity view. `repo` is one repository, or null for all of them; `repos` spells them as the API does. */
export function Activity({ repo, repos }: { repo: string | null; repos: readonly string[] }) {
	const adapter = useNuqsAdapter<FilterState>(addressSchema, { id: "activity", history: "replace" });
	return (
		<DataTableStoreProvider adapter={adapter}>
			<ActivityTable repo={repo} repos={repos} />
		</DataTableStoreProvider>
	);
}
