import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { StatusBadge } from "@feanor/status-badge";
import type { TraceSummary, TraceView } from "@/data/traces";
import { repoParams } from "@/lib/routes";
import { stepTime } from "@/lib/steps";
import { TRACE_STATUS } from "@/lib/trace-status";
import { spanCost, tokenCount, tokensIn } from "@/lib/trace-tree";

/** The trace's task, stage and result, its totals, and the run it belongs to with that run's other stages. */
export function TraceHeader({ repo, view, title }: { repo: string; view: TraceView; title: string | null }) {
	const { trace, run } = view;
	const status = TRACE_STATUS[trace.status];
	// In the order they ran, this one in its place.
	const stages: TraceSummary[] = [...run, trace].toSorted((a, b) => a.started_at - b.started_at);
	return (
		<div className="shrink-0 border-b px-5 py-4">
			<Link
				to="/r/$owner/$name/tasks/$issue"
				params={{ ...repoParams(repo), issue: trace.issue }}
				className="inline-flex max-w-full items-baseline gap-1.5 text-sm text-link hover:underline"
			>
				<span className="font-mono text-xs">#{trace.issue}</span>
				<span className="truncate">{title ?? "Open task"}</span>
			</Link>
			<div className="mt-1 flex flex-wrap items-center gap-2">
				<h2 className="text-lg font-semibold">{trace.stage}</h2>
				<StatusBadge tone={status.tone}>{status.label}</StatusBadge>
			</div>
			<dl className="mt-3 flex flex-wrap gap-x-8 gap-y-3 text-sm">
				<Fact label="Model">{trace.model}</Fact>
				<Fact label="Started">{new Date(trace.started_at).toLocaleString()}</Fact>
				<Fact label="Duration">{stepTime(trace.duration_ms)}</Fact>
				<Fact label="Tokens">
					{tokenCount(tokensIn(trace))} in · {tokenCount(trace.output_tokens)} out
				</Fact>
				<Fact label="Cost">{spanCost(trace.cost_usd)}</Fact>
				{/* So the turns' costs and this add up to the stage's. */}
				{trace.other_cost_usd !== null && trace.other_cost_usd > 0 && <Fact label="Other requests">{spanCost(trace.other_cost_usd)}</Fact>}
				<Fact label="Actions run">
					<a className="inline-flex items-center gap-1 text-link hover:underline" href={trace.run_url} target="_blank" rel="noreferrer">
						{trace.run_id} <ExternalLink className="size-3" />
					</a>
				</Fact>
				{run.length > 0 && (
					<Fact label="Stages in this run">
						<span className="flex flex-wrap gap-x-3">
							{stages.map((s) =>
								s.id === trace.id ? (
									<span key={s.id} aria-current="page">
										{s.stage}
									</span>
								) : (
									<Link key={s.id} className="text-link hover:underline" to="/r/$owner/$name/traces/$trace" params={{ ...repoParams(repo), trace: s.id }} search={{}}>
										{s.stage}
									</Link>
								),
							)}
						</span>
					</Fact>
				)}
			</dl>
		</div>
	);
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div>
			<dt className="text-xs text-muted-foreground">{label}</dt>
			<dd className="mt-0.5 font-mono text-xs">{children}</dd>
		</div>
	);
}
