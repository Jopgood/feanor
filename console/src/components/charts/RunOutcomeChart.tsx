import { Bar, BarChart, Cell, XAxis, YAxis } from "recharts";
import { FigCaption } from "@/components/blueprint/FigCaption";
import { EmptyState } from "@/components/blueprint/EmptyState";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { RunRow } from "@/lib/api";
import { duration, ago } from "@/lib/format";
import { RUN_STATUS_COLOR, RUN_STATUS_LABEL } from "@/components/charts/colors";
import type { RunPoint } from "@/lib/charts";

const config = { bar: { label: "Run" } } satisfies ChartConfig;

function Tip({ active, payload }: { active?: boolean; payload?: { payload: RunPoint }[] }) {
	const p = active ? payload?.[0]?.payload : undefined;
	if (!p) return null;
	return (
		<div className="rounded-md border bg-popover px-2.5 py-1.5 font-mono text-xs shadow-md">
			<div className="flex items-center gap-1.5 font-medium">
				<span className="size-2 shrink-0 rounded-[1px]" style={{ background: RUN_STATUS_COLOR[p.status] }} />
				{RUN_STATUS_LABEL[p.status]} {p.issue ? `#${p.issue}` : ""}
			</div>
			<div className="text-muted-foreground">
				{p.stage ?? "run"} · {duration(p.durationSec)} · {ago(p.startedAt)}
			</div>
		</div>
	);
}

/** One bar per run, in run order, coloured by status. */
export function RunOutcomeChart({ series, fig }: { series: RunPoint[]; fig: number }) {
	const statuses = [...new Set(series.map((p) => p.status))] as RunRow["status"][];
	return (
		<figure className="space-y-2">
			{series.length === 0 ? (
				<EmptyState className="h-[120px]">No runs yet. Outcomes appear here as the factory runs.</EmptyState>
			) : (
				<>
					<ChartContainer config={config} className="aspect-auto h-[120px] w-full">
						<BarChart data={series} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} barCategoryGap={2} accessibilityLayer>
							<XAxis dataKey="n" tickLine={false} axisLine={false} tickMargin={6} interval="preserveStartEnd" fontSize={11} fontFamily="var(--font-mono)" />
							<YAxis hide domain={[0, 1]} />
							<ChartTooltip cursor={{ fill: "var(--accent)" }} content={<Tip />} />
							<Bar dataKey={() => 1} maxBarSize={22} radius={[1, 1, 0, 0]} isAnimationActive={false}>
								{series.map((p) => (
									<Cell key={p.id} fill={RUN_STATUS_COLOR[p.status]} />
								))}
							</Bar>
						</BarChart>
					</ChartContainer>
					<div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
						{statuses.map((s) => (
							<span key={s} className="flex items-center gap-1.5">
								<span className="size-2 shrink-0 rounded-[1px]" style={{ background: RUN_STATUS_COLOR[s] }} />
								{RUN_STATUS_LABEL[s]}
							</span>
						))}
					</div>
				</>
			)}
			<FigCaption n={fig}>Run outcomes, last {series.length || 50} runs</FigCaption>
		</figure>
	);
}
