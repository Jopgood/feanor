import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { DataTableFetchError } from "@/lib/data-table";

/** When `/api/activity` fails: say so, rather than showing an empty log. */
export function ActivityError({ error, retry }: { error: Error; retry: () => void }) {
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
