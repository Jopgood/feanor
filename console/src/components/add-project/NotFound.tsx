import { EmptyState } from "@/components/blueprint/EmptyState";
import { formatHash } from "@/lib/route";

/** The API answers 404 when the App isn't installed on the repository or the user lacks admin. */
export function NotFound({ repo }: { repo: string }) {
	return (
		<div className="p-6">
			<EmptyState className="h-48 flex-col gap-2">
				<span className="text-sm font-medium text-foreground">Not found or no access</span>
				<span>
					You can add <span className="font-mono">{repo}</span> only when the Feanor App is installed on it and you have admin on it.
				</span>
				<a className="text-link hover:underline" href={formatHash({ kind: "add", repo: null })}>
					Pick another repository
				</a>
			</EmptyState>
		</div>
	);
}
