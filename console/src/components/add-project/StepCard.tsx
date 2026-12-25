import { useEffect, useRef, type ReactNode } from "react";
import { StatusBadge } from "@feanor/status-badge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { STEP_TONE, type StepStatus } from "./status";

/** One numbered step with its status. The current step is highlighted and scrolled into view. */
export function StepCard({ n, title, badge, status, current, children }: { n: number; title: string; badge?: ReactNode; status: StepStatus; current: boolean; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (current) ref.current?.scrollIntoView?.({ block: "nearest" });
	}, [current]);
	return (
		<Card ref={ref} aria-current={current ? "step" : undefined} className={cn("gap-3 px-5 py-4", current && "ring-2 ring-ring/40")}>
			<div className="flex items-center gap-3">
				<span className="font-mono text-xs text-muted-foreground">{String(n).padStart(2, "0")}</span>
				<h2 className="text-sm font-medium">{title}</h2>
				{badge}
				<StatusBadge tone={STEP_TONE[status].tone} className="ml-auto">
					{STEP_TONE[status].label}
				</StatusBadge>
			</div>
			<div className="space-y-3">{children}</div>
		</Card>
	);
}
