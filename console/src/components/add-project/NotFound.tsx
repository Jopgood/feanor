import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Link } from "@tanstack/react-router";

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
					<Link className="text-link hover:underline" to="/add">
						Pick another repository
					</Link>
				</EmptyContent>
			</Empty>
		</div>
	);
}
