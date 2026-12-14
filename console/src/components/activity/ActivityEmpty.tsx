import { Filter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { type FilterState, STATE_KEYS } from "@/lib/activity-schema";
import { emptyRange } from "@/lib/activity-time";
import { isActive } from "@/lib/filters";
import { useFilterActions } from "@/lib/store/hooks/useFilterActions";
import { useFilterState } from "@/lib/store/hooks/useFilterState";
import { CLEARED } from "./constants";

/** When nothing matches: say so, with one click to widen the time range or clear the filters. */
export function ActivityEmpty({ now }: { now: number }) {
	const at = useFilterState<FilterState, (Date | null)[]>((s) => s.at);
	const filtered = useFilterState<FilterState, boolean>((s) => Object.entries(s).some(([k, v]) => !STATE_KEYS.has(k) && k !== "at" && isActive(v)));
	const { setFilters } = useFilterActions<FilterState>();
	const { title, ranged, wider } = emptyRange(at, now);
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
				{ranged && !wider && (
					<Button variant="outline" size="sm" onClick={() => setFilters({ at: [] })}>
						Any time
					</Button>
				)}
				{(filtered || ranged) && (
					<Button size="sm" onClick={() => setFilters(CLEARED)}>
						Clear filters
					</Button>
				)}
			</EmptyContent>
		</Empty>
	);
}
