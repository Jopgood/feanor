import { STATUS } from "@/components/status";
import { TASK_STATUS_COLOR } from "@/components/charts/colors";
import type { Status } from "@/data/tasks";
import { cn } from "@/lib/utils";

const ORDER: Status[] = ["waiting", "running", "failed", "done"];

/** Waiting, Running, Failed and Done counts. Clicking one selects the matching tab. */
export function StatusCountRow({
	counts,
	active,
	onSelect,
}: {
	counts: Record<Status, number>;
	active: string;
	onSelect: (s: Status) => void;
}) {
	return (
		<div className="grid grid-cols-4 gap-2" role="group" aria-label="Task status counts">
			{ORDER.map((s) => (
				<button
					key={s}
					type="button"
					onClick={() => onSelect(s)}
					aria-pressed={active === s}
					className={cn(
						"cursor-pointer rounded-md border bg-card px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
						active === s && "border-foreground/40 bg-accent",
					)}
				>
					<div className="flex items-center gap-1.5 font-mono text-[11px] tracking-wider text-muted-foreground uppercase">
						<span className="size-2 shrink-0 rounded-[1px]" style={{ background: TASK_STATUS_COLOR[s] }} />
						{STATUS[s].label}
					</div>
					<div className="mt-1 font-mono text-2xl leading-none font-medium tabular-nums">{counts[s]}</div>
				</button>
			))}
		</div>
	);
}
