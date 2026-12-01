import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A numbered mono section header over a thin rule with tick marks: `01 STAGES`. */
export function SectionHeader({
	n,
	title,
	className,
	children,
}: {
	n: number;
	title: string;
	className?: string;
	children?: ReactNode;
}) {
	return (
		<div className={cn("space-y-1.5", className)}>
			<div className="flex items-baseline gap-2 font-mono text-xs tracking-wider uppercase">
				<span className="text-muted-foreground">{String(n).padStart(2, "0")}</span>
				<h2 className="font-medium">{title}</h2>
				{children && <span className="ml-auto normal-case tracking-normal text-muted-foreground">{children}</span>}
			</div>
			<div className="rule-ticks" aria-hidden />
		</div>
	);
}
