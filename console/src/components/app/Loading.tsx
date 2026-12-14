import { Spinner } from "@/components/ui/spinner";

export function Loading() {
	return (
		<div className="flex items-center gap-2 p-6 text-muted-foreground">
			<Spinner /> Loading…
		</div>
	);
}
