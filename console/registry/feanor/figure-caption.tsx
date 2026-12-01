import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A figure caption in the drawing style: `[ fig. 1 ] Run outcomes`. */
export function FigureCaption({ n, className, children }: { n: number; className?: string; children?: ReactNode }) {
	return (
		<figcaption className={cn("font-mono text-xs text-muted-foreground", className)}>
			[ fig. {n} ]{children && <span className="ml-2">{children}</span>}
		</figcaption>
	);
}
