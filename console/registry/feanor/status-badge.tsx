import type { ComponentProps } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type Tone = "amber" | "blue" | "green" | "red" | "grey";

// Colours come from the --status-* tokens of the Feanor style.
const TONES: Record<Tone, string> = {
	amber: "bg-status-amber-bg text-status-amber-foreground",
	blue: "bg-status-blue-bg text-status-blue-foreground",
	green: "bg-status-green-bg text-status-green-foreground",
	red: "bg-status-red-bg text-status-red-foreground",
	grey: "bg-status-grey-bg text-status-grey-foreground",
};

/** A mono status pill in one of the five Feanor tones. */
export function StatusBadge({ tone, className, ...props }: { tone: Tone } & Omit<ComponentProps<typeof Badge>, "variant">) {
	return <Badge variant="secondary" data-tone={tone} className={cn(TONES[tone], className)} {...props} />;
}
