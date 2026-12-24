import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { StatusBadge as ToneBadge } from "@feanor/status-badge";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type ApiFailure, failure } from "@/data/client";
import { type TaskDetail, taskQuery } from "@/data/steps";
import { repoParams } from "@/lib/routes";
import { noTraceLabel, resultLabel, stepRows, stepTime, stepTotals, usd } from "@/lib/steps";
import { TRACE_STATUS } from "@/lib/trace-status";
import { UNKNOWN } from "@/lib/trace-tree";

/** A task's traced steps: one row per run of a stage, those that were cut off included, with totals. */
export function StepsTable({ repo, issue }: { repo: string; issue: number }) {
	const { data, error } = useQuery(taskQuery(repo, issue));
	return (
		<>
			<Separator />
			<section className="p-5" aria-label="Steps">
				<h3 className="mb-2 text-sm font-semibold">Steps</h3>
				<StepsBody repo={repo} data={data ?? null} error={failure(error)} />
			</section>
		</>
	);
}

function StepsBody({ repo, data, error }: { repo: string; data: TaskDetail | null; error: ApiFailure | null }) {
	if (!data) {
		return <p className="text-sm text-muted-foreground">{error ? `Couldn't load the steps: ${error.message}` : "Loading steps…"}</p>;
	}
	const rows = stepRows(data);
	if (rows.length === 0) return <p className="text-sm text-muted-foreground">No steps traced yet.</p>;
	const cutOff = rows.flatMap((r) => (r.kind === "interrupted" ? [r.trace] : []));
	// The totals are of the rows shown. A cut-off stage's cost can be unknown, and the footer says so.
	const total = stepTotals([...data.steps, ...cutOff.map((t) => ({ cost_usd: t.cost_usd ?? 0, duration_ms: t.duration_ms, questions: 0 }))]);
	const costKnown = data.steps.length > 0 || cutOff.some((t) => t.cost_usd !== null);
	const notes = [
		`${data.steps.length} ${data.steps.length === 1 ? "step" : "steps"}`,
		...(cutOff.length ? [`${cutOff.length} interrupted${cutOff.some((t) => t.cost_usd === null) ? " (cost not known)" : ""}`] : []),
		...(total.questions ? [`${total.questions} ${total.questions === 1 ? "question" : "questions"}`] : []),
	];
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
					<TableHead>Trace</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{rows.map((r, i) => {
					if (r.kind === "interrupted") {
						const { trace: t } = r;
						return (
							<Row
								key={t.id}
								stage={t.stage}
								runUrl={t.run_url}
								model={t.model}
								effort={UNKNOWN}
								cost={t.cost_usd === null ? UNKNOWN : usd(t.cost_usd)}
								ms={t.duration_ms}
								result={TRACE_STATUS.interrupted}
								trace={<TraceLink repo={repo} id={t.id} stage={t.stage} />}
							/>
						);
					}
					const { step: s } = r;
					const missing = noTraceLabel(s.trace.status);
					return (
						<Row
							key={s.trace.id ?? i}
							stage={s.stage}
							runUrl={s.run_url}
							model={s.model}
							effort={s.effort ?? "default"}
							cost={usd(s.cost_usd)}
							ms={s.duration_ms}
							result={resultLabel(s.result)}
							trace={missing === null && s.trace.id ? <TraceLink repo={repo} id={s.trace.id} stage={s.stage} /> : <span className="text-muted-foreground">{missing}</span>}
						/>
					);
				})}
			</TableBody>
			<TableFooter>
				<TableRow>
					<TableCell colSpan={3}>
						Total <span className="font-normal text-muted-foreground">· {notes.join(" · ")}</span>
					</TableCell>
					<TableCell className="text-right font-mono text-xs">{costKnown ? usd(total.cost) : UNKNOWN}</TableCell>
					<TableCell className="text-right font-mono text-xs">{stepTime(total.ms)}</TableCell>
					<TableCell colSpan={2} />
				</TableRow>
			</TableFooter>
		</Table>
	);
}

function TraceLink({ repo, id, stage }: { repo: string; id: string; stage: string }) {
	return (
		<Link className="text-link hover:underline" to="/r/$owner/$name/traces/$trace" params={{ ...repoParams(repo), trace: id }} search={{}} aria-label={`Open the ${stage} trace`}>
			Open trace
		</Link>
	);
}

function Row({
	stage,
	runUrl,
	model,
	effort,
	cost,
	ms,
	result,
	trace,
}: {
	stage: string;
	runUrl: string;
	model: string;
	effort: string;
	cost: string;
	ms: number;
	result: ReturnType<typeof resultLabel>;
	trace: ReactNode;
}) {
	return (
		<TableRow>
			<TableCell className="font-medium">
				<a className="inline-flex items-center gap-1.5 hover:underline" href={runUrl} target="_blank" rel="noreferrer">
					{stage}
					<ExternalLink className="size-3 text-muted-foreground" />
				</a>
			</TableCell>
			<TableCell className="font-mono text-xs">{model}</TableCell>
			<TableCell className="text-muted-foreground">{effort}</TableCell>
			<TableCell className="text-right font-mono text-xs">{cost}</TableCell>
			<TableCell className="text-right font-mono text-xs">{stepTime(ms)}</TableCell>
			<TableCell>
				<ToneBadge tone={result.tone}>{result.label}</ToneBadge>
			</TableCell>
			<TableCell className="text-sm">{trace}</TableCell>
		</TableRow>
	);
}
