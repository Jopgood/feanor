import { ExternalLink } from "lucide-react";
import { RunBadge } from "@/components/status";
import { Badge, Card } from "@/components/ui";
import type { Automation, Blueprint, RunRow } from "@/lib/api";
import { ago, duration } from "@/lib/format";

const th = "px-4 py-2.5 text-left text-xs font-medium text-muted";
const td = "px-4 py-3";

export function Runs({ runs, onOpenTask }: { runs: RunRow[]; onOpenTask: (n: number) => void }) {
	return (
		<div className="p-6">
			<Card className="overflow-hidden">
				<table className="w-full text-sm">
					<thead className="border-b bg-sidebar">
						<tr>
							{["Status", "Stage", "Task", "Duration", "Started", ""].map((h) => (
								<th key={h} className={th}>
									{h}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{runs.length === 0 && (
							<tr>
								<td className={td} colSpan={6}>
									<span className="text-muted">No runs yet.</span>
								</td>
							</tr>
						)}
						{runs.map((r) => (
							<tr key={r.id} className="border-b last:border-b-0">
								<td className={td}>
									<RunBadge status={r.status} />
								</td>
								<td className={td}>{r.stage ?? <span className="text-muted">-</span>}</td>
								<td className={td}>
									{r.issue ? (
										<button className="cursor-pointer font-mono hover:underline" onClick={() => onOpenTask(r.issue!)}>
											#{r.issue}
										</button>
									) : (
										<span className="text-muted">-</span>
									)}
									<span className="ml-2 text-xs text-muted">{r.event}</span>
								</td>
								<td className={td}>{duration(r.durationSec)}</td>
								<td className={`${td} text-muted`}>{ago(r.startedAt)}</td>
								<td className={td}>
									<a href={r.url} target="_blank" rel="noreferrer" aria-label="Open run">
										<ExternalLink className="size-4 text-muted" />
									</a>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</Card>
		</div>
	);
}

export function Automations({ automations }: { automations: Automation[] }) {
	return (
		<div className="space-y-3 p-6">
			{automations.map((a) => (
				<Card key={a.id} className="flex items-start justify-between gap-4 p-4">
					<div className="min-w-0">
						<div className="font-medium">{a.name}</div>
						<div className="mt-1 text-sm text-muted">{a.description}</div>
						<div className="mt-2 font-mono text-xs text-muted">
							{a.provider ?? "-"} · {a.event ?? "-"}
						</div>
					</div>
					<Badge tone={a.enabled ? "green" : "grey"}>{a.enabled ? "On" : "Off"}</Badge>
				</Card>
			))}
			<p className="text-xs text-muted">
				Read-only. Set <code className="font-mono">enabled: false</code> in an automation's frontmatter to turn it off.
			</p>
		</div>
	);
}

export function BlueprintView({ bp }: { bp: Blueprint }) {
	return (
		<div className="grid grid-cols-[1fr_320px] items-start gap-4 p-6">
			<div className="space-y-3">
				<h2 className="text-sm font-semibold">Stages</h2>
				{bp.stages.map((s, i) => (
					<Card key={s.name} className="p-4">
						<div className="flex items-center gap-2">
							<span className="font-mono text-xs text-muted">{i + 1}</span>
							<span className="font-semibold">{s.name}</span>
							<Badge>{s.worker}</Badge>
							<span className="ml-auto text-xs text-muted">
								{s.routes.map((r) => r.stage).join(" · ") || "end"}
							</span>
						</div>
						{s.routes.length > 0 && (
							<ul className="mt-2 space-y-0.5 text-xs text-muted">
								{s.routes.map((r) => (
									<li key={r.stage}>
										→ <span className="font-mono">{r.stage}</span>
										{r.when && `: ${r.when}`}
									</li>
								))}
							</ul>
						)}
						{s.instructions && (
							<pre className="mt-3 max-h-40 overflow-auto rounded-md bg-accent p-3 font-mono text-xs whitespace-pre-wrap">
								{s.instructions.trim()}
							</pre>
						)}
					</Card>
				))}
			</div>
			<div className="space-y-3">
				<h2 className="text-sm font-semibold">Workers</h2>
				{bp.workers.map((w) => (
					<Card key={w.name} className="p-4">
						<div className="flex items-center gap-2">
							<span className="font-semibold">{w.name}</span>
							{w.model && <Badge>{w.model}</Badge>}
						</div>
						{w.description && <p className="mt-1 text-sm text-muted">{w.description}</p>}
						<pre className="mt-3 max-h-48 overflow-auto rounded-md bg-accent p-3 font-mono text-xs whitespace-pre-wrap">
							{w.instructions}
						</pre>
					</Card>
				))}
				<p className="text-xs text-muted">Read-only, from .factory/ on the default branch.</p>
			</div>
		</div>
	);
}
