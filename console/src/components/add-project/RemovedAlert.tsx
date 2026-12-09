import { Check } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** After Remove project: what stays, and where to take the App off the repository. */
export function RemovedAlert({ repo, otherOrgLinks, settingsUrl }: { repo: string; otherOrgLinks: number; settingsUrl: string | null }) {
	return (
		<Alert>
			<Check />
			<AlertTitle>Removed {repo} from Feanor in this Linear workspace</AlertTitle>
			<AlertDescription>
				<span>
					Its links are deleted. Its <code>.factory/</code>, workflow and secret stay in the repository.{" "}
					{settingsUrl && (
						<>
							To take the App off the repository,{" "}
							<a className="text-link hover:underline" href={settingsUrl} target="_blank" rel="noreferrer">
								open the installation's settings on GitHub
							</a>
							.
						</>
					)}
				</span>
				{otherOrgLinks > 0 && (
					<span>
						{otherOrgLinks} {otherOrgLinks === 1 ? "link" : "links"} in other Linear workspaces remain.
					</span>
				)}
			</AlertDescription>
		</Alert>
	);
}
