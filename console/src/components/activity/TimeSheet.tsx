import type { ActivityRow } from "@/lib/activity-schema";

/** The sheet's time: the browser's time zone, and UTC under it. */
export function TimeSheet({ row }: { row: ActivityRow }) {
	const at = row.at instanceof Date ? row.at : new Date(row.at);
	return (
		<span className="flex flex-col items-end font-mono text-xs">
			<span>{at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}</span>
			<span className="text-muted-foreground">{at.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC")}</span>
		</span>
	);
}
