import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * A faint dotted or grid background. Use it on page headers and empty states only,
 * never behind a table or the thread.
 */
export function BlueprintSurface({
	variant = "dots",
	className,
	...props
}: ComponentProps<"div"> & { variant?: "dots" | "grid" }) {
	return <div className={cn(variant === "grid" ? "bg-grid" : "bg-dots", className)} {...props} />;
}
