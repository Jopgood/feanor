import type { ActivityRow } from "@/lib/activity-schema";
import { taskLabel } from "@/lib/activity-links";

/** The Task column: `repo#issue`, with the integration's ID when there is one. */
export function TaskCell({ row, scoped }: { row: ActivityRow; scoped: boolean }) {
	const { issue, ref } = taskLabel(row, scoped);
	if (!issue && !ref) return <span className="text-muted-foreground">-</span>;
	return (
		<span className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
			{issue && <span className="truncate">{issue}</span>}
			{ref && <span className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">{ref}</span>}
		</span>
	);
}
