import type { TimelineChartSeries } from "@/components/data-table/data-table-chart/timeline-chart";
import { addressSchema, type FilterState, LEVELS } from "@/lib/activity-schema";
import { schemaDefaults } from "@/lib/activity-query";

/** The timeline chart's series, one per level. */
export const SERIES: TimelineChartSeries[] = [
	{ key: "error", label: "Error", color: "var(--error)" },
	{ key: "warn", label: "Warn", color: "var(--warning)" },
	{ key: "info", label: "Info", color: "var(--info)" },
	{ key: "debug", label: "Debug", color: "var(--muted-foreground)" },
];
// The chart stacks the levels in the order the schema lists them.
if (SERIES.length !== LEVELS.length) throw new Error("every level needs a chart series");

/** The filter state with every filter cleared; Live is left alone. */
export const CLEARED: Partial<FilterState> = Object.fromEntries(Object.entries(schemaDefaults(addressSchema)).filter(([k]) => k !== "live"));
