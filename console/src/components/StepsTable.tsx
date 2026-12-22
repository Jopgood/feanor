import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { StatusBadge as ToneBadge } from "@feanor/status-badge";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type ApiFailure, failure } from "@/data/client";
import { type TaskDetail, taskQuery } from "@/data/steps";
import { resultLabel, stepTime, stepTotals, usd } from "@/lib/steps";

/** A task's traced steps: one row per run of a stage, with totals. */
export function StepsTable({ repo, issue }: { repo: string; issue: number }) {
	const { data, error } = useQuery(taskQuery(repo, issue));
	return (
		<>
			<Separator />
			<section className="p-5" aria-label="Steps">
				<h3 className="mb-2 text-sm font-semibold">Steps</h3>
				<StepsBody data={data ?? null} error={failure(error)} />
			</section>
		</>
	);
}

function StepsBody({ data, error }: { data: TaskDetail | null; error: ApiFailure | null }) {
	if (!data) {
		return <p className="text-sm text-muted-foreground">{error ? `Couldn't load the steps: ${error.message}` : "Loading steps…"}</p>;
	}
	const steps = data.steps;
	if (steps.length === 0) return <p className="text-sm text-muted-foreground">No steps traced yet.</p>;
	const total = stepTotals(steps);
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Stage</TableHead>
					<TableHead>Model</TableHead>
					<TableHead>Effort</TableHead>
					<TableHead className="text-right">Cost</TableHead>
					<TableHead className="text-right">Time</TableHead>
					<TableHead>Result</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{steps.map((s, i) => {
					const result = resultLabel(s.result);
					return (
						<TableRow key={i}>
							<TableCell className="font-medium">
								<a className="inline-flex items-center gap-1.5 hover:underline" href={s.run_url} target="_blank" rel="noreferrer">
									{s.stage}
									<ExternalLink className="size-3 text-muted-foreground" />
								</a>
							</TableCell>
							<TableCell className="font-mono text-xs">{s.model}</TableCell>
							<TableCell className="text-muted-foreground">{s.effort ?? "default"}</TableCell>
							<TableCell className="text-right font-mono text-xs">{usd(s.cost_usd)}</TableCell>
							<TableCell className="text-right font-mono text-xs">{stepTime(s.duration_ms)}</TableCell>
							<TableCell>
								<ToneBadge tone={result.tone}>{result.label}</ToneBadge>
							</TableCell>
						</TableRow>
					);
				})}
			</TableBody>
			<TableFooter>
				<TableRow>
					<TableCell colSpan={3}>
						Total · {steps.length} {steps.length === 1 ? "step" : "steps"}
						{total.questions > 0 && (
							<span className="font-normal text-muted-foreground">
								{" "}
								· {total.questions} {total.questions === 1 ? "question" : "questions"}
							</span>
						)}
					</TableCell>
					<TableCell className="text-right font-mono text-xs">{usd(total.cost)}</TableCell>
					<TableCell className="text-right font-mono text-xs">{stepTime(total.ms)}</TableCell>
					<TableCell />
				</TableRow>
			</TableFooter>
		</Table>
	);
}
