import { CircleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { failed, type PermissionGaps, type Step } from "@/data/projects";
import { StepError } from "./StepError";

/** Behavior 4: what the installation lacks, with a link to accept it. */
export function PermissionsAlert({ perms, onRetry }: { perms: Step<PermissionGaps>; onRetry: () => unknown }) {
	if (failed(perms)) return <StepError error={`Couldn't read the App's permissions: ${perms.error}`} onRetry={onRetry} />;
	const required = [...perms.missing, ...perms.events.map((e) => `${e} (event)`)];
	if (required.length)
		return (
			<Alert variant="destructive" className="border-status-red-line bg-status-red-wash text-status-red-foreground">
				<CircleAlert />
				<AlertTitle>The App's installation is missing what Feanor needs</AlertTitle>
				<AlertDescription className="text-status-red-foreground">
					<span>{required.join(", ")}. The steps below may fail until you accept them.</span>
					<a className="font-medium underline" href={perms.settingsUrl} target="_blank" rel="noreferrer">
						Accept the permissions on GitHub
					</a>
				</AlertDescription>
			</Alert>
		);
	if (perms.optional.length)
		return (
			<p className="text-xs text-muted-foreground">
				The App has every required permission. It doesn't have {perms.optional.join(", ")}, so step 4 uses the command line.
			</p>
		);
	return <p className="text-xs text-muted-foreground">The App has every permission Feanor needs.</p>;
}
