import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { formatHash } from "@/lib/route";

/** The API answers 404 when the App isn't installed on the repository or the user lacks admin. */
export function NotFound({ repo }: { repo: string }) {
	return (
		<div className="p-6">
			<Empty className="border">
				<EmptyHeader>
					<EmptyTitle>Not found or no access</EmptyTitle>
					<EmptyDescription>
						You can add <span className="font-mono">{repo}</span> only when the Feanor App is installed on it and you have admin on it.
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<a className="text-link hover:underline" href={formatHash({ kind: "add", repo: null })}>
						Pick another repository
					</a>
				</EmptyContent>
			</Empty>
		</div>
	);
}
