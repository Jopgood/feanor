import type { ReactNode } from "react";
import { BlueprintSurface } from "@feanor/blueprint-surface";
import { cn } from "@/lib/utils";

/** The empty state: a short mono message on a faint dotted backdrop. */
export function EmptyState({ className, children }: { className?: string; children: ReactNode }) {
	return (
		<BlueprintSurface
			className={cn(
				"flex items-center justify-center rounded-md border border-dashed px-4 py-8 text-center font-mono text-xs text-muted-foreground",
				className,
			)}
		>
			{children}
		</BlueprintSurface>
	);
}
