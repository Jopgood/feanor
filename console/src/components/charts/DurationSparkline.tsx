import { Line, LineChart, YAxis } from "recharts";
import { FigCaption } from "@/components/blueprint/FigCaption";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { duration } from "@/lib/format";
import type { RunPoint } from "@/lib/charts";

const config = { durationSec: { label: "Duration", color: "var(--foreground)" } } satisfies ChartConfig;

/** A sparkline of run durations in run order. Shows nothing when there are no runs. */
export function DurationSparkline({ series, fig }: { series: RunPoint[]; fig: number }) {
	if (series.length === 0) return null;
	const last = series[series.length - 1].durationSec;
	const avg = Math.round(series.reduce((a, p) => a + p.durationSec, 0) / series.length);
	return (
		<figure className="space-y-2">
			<div className="font-mono text-xs text-muted-foreground">
				latest <span className="text-foreground">{duration(last)}</span> · avg <span className="text-foreground">{duration(avg)}</span>
			</div>
			<ChartContainer config={config} className="aspect-auto h-[48px] w-full">
				<LineChart data={series} margin={{ top: 4, right: 4, bottom: 4, left: 4 }} accessibilityLayer>
					<YAxis hide domain={[0, "dataMax"]} />
					<ChartTooltip
						cursor={false}
						content={({ active, payload }) =>
							active && payload?.[0] ? (
								<div className="rounded-md border bg-popover px-2 py-1 font-mono text-xs shadow-md">
									{duration(Number(payload[0].value))}
								</div>
							) : null
						}
					/>
					<Line dataKey="durationSec" type="monotone" stroke="var(--color-durationSec)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
				</LineChart>
			</ChartContainer>
			<FigCaption n={fig}>Run duration</FigCaption>
		</figure>
	);
}
