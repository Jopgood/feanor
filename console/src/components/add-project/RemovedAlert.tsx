import { Check } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** After Remove project: what stays, and where to take the App off the repository. */
export function RemovedAlert({ repo, others, settingsUrl }: { repo: string; others: number; settingsUrl: string | null }) {
	return (
		<Alert>
			<Check />
			<AlertTitle>Disconnected {repo} from your integrations</AlertTitle>
			<AlertDescription>
				<span>
					Its <code>.factory/</code>, workflow and secret stay in the repository.{" "}
					{settingsUrl && (
						<>
							To stop its tasks altogether, take the App off the repository:{" "}
							<a className="text-link hover:underline" href={settingsUrl} target="_blank" rel="noreferrer">
								open the installation's settings on GitHub
							</a>
							.
						</>
					)}
				</span>
				{others > 0 && (
					<span>
						{others} {others === 1 ? "connection" : "connections"} from other people's accounts remain.
					</span>
				)}
			</AlertDescription>
		</Alert>
	);
}
