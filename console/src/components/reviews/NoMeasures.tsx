import { ScanSearch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

/** Nothing to measure: no review yet, or none of a pull request merged in the period. `onAll` widens it to all time. */
export function NoMeasures({ reviewed, onAll }: { reviewed: number; onAll: (() => void) | null }) {
	return (
		<Card>
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<ScanSearch />
					</EmptyMedia>
					<EmptyTitle>{reviewed === 0 ? "No reviews yet" : onAll ? "Nothing merged in this period" : "Nothing merged yet"}</EmptyTitle>
					<EmptyDescription>
						{reviewed === 0
							? "Feanor reviews each pull request it opens. The measures show here once a reviewed one is merged."
							: `${reviewed} ${reviewed === 1 ? "pull request has" : "pull requests have"} been reviewed. Only merged ones are measured, and a merge can take an hour to show.`}
					</EmptyDescription>
				</EmptyHeader>
				{reviewed > 0 && onAll && (
					<EmptyContent>
						<Button variant="outline" size="sm" onClick={onAll}>
							Show all time
						</Button>
					</EmptyContent>
				)}
			</Empty>
		</Card>
	);
}
