import { Fragment } from "react";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { PresetMeasures } from "@/data/reviews";
import { type MeasureRow, presetLabel } from "@/lib/reviews";
import { cn } from "@/lib/utils";

const th = "h-auto px-4 py-2.5 font-mono text-[11px] font-medium tracking-wider text-muted-foreground uppercase";
const td = "px-4 py-3";

/** Measures as rows and presets as columns. A group with a title gets a row of its own above it. */
export function MeasuresTable({ label, presets, groups }: { label: string; presets: PresetMeasures[]; groups: { title?: string; rows: MeasureRow[] }[] }) {
	return (
		<Card className="overflow-hidden py-0">
			<Table aria-label={label}>
				<TableHeader className="bg-sidebar">
					<TableRow className="hover:bg-transparent">
						<TableHead className={th}>Measure</TableHead>
						{presets.map((p) => (
							<TableHead key={p.preset} className={cn(th, "w-48 text-right")}>
								<span className="text-foreground">{presetLabel(p.preset)}</span>
								<div className="tracking-normal normal-case">
									{p.pulls} merged {p.pulls === 1 ? "pull request" : "pull requests"}
								</div>
							</TableHead>
						))}
					</TableRow>
				</TableHeader>
				<TableBody>
					{groups.map(({ title, rows }, i) => (
						<Fragment key={title ?? i}>
							{title && (
								<TableRow className="bg-muted/50 hover:bg-muted/50">
									<TableHead scope="rowgroup" colSpan={presets.length + 1} className="h-auto px-4 py-2 text-xs">
										{title}
									</TableHead>
								</TableRow>
							)}
							{rows.map((r) => (
								<TableRow key={r.name} className="hover:bg-transparent">
									<TableHead scope="row" className={cn(td, "h-auto whitespace-normal")}>
										{r.name}
										{r.about && <div className="text-xs font-normal text-muted-foreground">{r.about}</div>}
									</TableHead>
									{presets.map((p) => {
										const { value, detail } = r.cell(p);
										return (
											<TableCell key={p.preset} className={cn(td, "text-right tabular-nums")}>
												<span className={detail === null ? "text-muted-foreground" : "font-medium"}>{value}</span>
												{detail !== null && <div className="text-xs text-muted-foreground">{detail}</div>}
											</TableCell>
										);
									})}
								</TableRow>
							))}
						</Fragment>
					))}
				</TableBody>
			</Table>
		</Card>
	);
}
