import { Alert, AlertDescription } from "@/components/ui/alert";
import type { ApiFailure } from "@/data/client";

/** The page's error banner, below the header: an API error or a failed action. */
export function Banner({ failure }: { failure: ApiFailure | null }) {
	if (!failure) return null;
	return (
		<Alert variant="destructive" className="mx-6 mt-4 w-auto border-status-red-line bg-status-red-wash text-status-red-foreground">
			<AlertDescription className="text-status-red-foreground">{failure.message}</AlertDescription>
		</Alert>
	);
}

/** The failure a banner shows: the view's own API error, else the repository list's. Offline shows in the header instead. */
export const apiError = (...failures: (ApiFailure | null)[]) => failures.find((f) => f?.kind === "api") ?? null;
