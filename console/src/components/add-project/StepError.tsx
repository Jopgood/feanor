import { CircleAlert, RotateCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/** A step's own error, with Try again; the other steps still render (behavior 13). */
export function StepError({ error, onRetry }: { error: string; onRetry: () => unknown }) {
	const [busy, setBusy] = useState(false);
	return (
		<div role="alert" className="flex items-center gap-3 rounded-md border border-status-red-line bg-status-red-wash px-4 py-3 text-sm text-status-red-foreground">
			<CircleAlert className="size-4 shrink-0" />
			<span className="min-w-0 flex-1">{error}</span>
			<Button
				variant="outline"
				size="sm"
				disabled={busy}
				onClick={async () => {
					setBusy(true);
					try {
						await onRetry();
					} finally {
						setBusy(false);
					}
				}}
			>
				{busy ? <Spinner /> : <RotateCw className="size-3.5" />} Try again
			</Button>
		</div>
	);
}
