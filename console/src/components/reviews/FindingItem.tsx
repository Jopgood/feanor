import { ChevronDown } from "lucide-react";
import Markdown from "react-markdown";
import { StatusBadge as ToneBadge } from "@feanor/status-badge";
import { ChangeOutcome } from "@/components/reviews/OutcomeForm";
import { OutcomeLine } from "@/components/reviews/OutcomeLine";
import { TraceOrWhy } from "@/components/TraceLink";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { Finding, ReviewComment, ReviewedPull } from "@/data/reviews";
import { fileUrl, outcomeLabel, VERDICT } from "@/lib/reviews";

/** A finding: what it is and where, its outcome with who set it, the control to change it, and its details behind a toggle. */
export function FindingItem({ repo, issue, finding: f, pull, showPull, comments }: { repo: string; issue: number; finding: Finding; pull: ReviewedPull["state"]; showPull: boolean; comments: ReviewComment[] }) {
	const outcome = outcomeLabel(f.outcome?.outcome ?? null, pull);
	return (
		<Collapsible role="listitem" className="group/finding flex flex-col items-stretch gap-2 rounded-md border px-4 pt-3 pb-2">
			<div className="flex items-start justify-between gap-4">
				<div className="min-w-0 space-y-1">
					<div className="flex flex-wrap items-center gap-2">
						<ToneBadge tone={VERDICT[f.verdict].tone}>{VERDICT[f.verdict].label}</ToneBadge>
						<ToneBadge tone={outcome.tone}>{outcome.label}</ToneBadge>
					</div>
					<div className="text-sm font-medium break-words">{f.title}</div>
					<div className="flex flex-wrap gap-x-1.5 text-sm text-muted-foreground">
						<a className="font-mono text-xs leading-5 break-all hover:underline" href={fileUrl(repo, f)} target="_blank" rel="noreferrer">
							{f.file}
							{f.line === null ? "" : `:${f.line}`}
						</a>
						<span>· {f.severity} severity</span>
						<span>· {f.lens}</span>
						<span>
							· {showPull && `#${f.pr}, `}round {f.round}
						</span>
						<span>
							· <TraceOrWhy repo={repo} trace={f.trace} of="review's" />
						</span>
					</div>
				</div>
				<ChangeOutcome repo={repo} issue={issue} finding={f} />
			</div>
			{f.outcome && <OutcomeLine repo={repo} set={f.outcome} comments={comments} />}
			<CollapsibleTrigger asChild>
				<Button variant="ghost" size="sm" className="-ml-2.5 self-start text-muted-foreground">
					<ChevronDown className="transition-transform group-data-[state=open]/finding:rotate-180" />
					{f.others.length ? `Details and ${f.others.length} other ${f.others.length === 1 ? "outcome" : "outcomes"}` : "Details"}
				</Button>
			</CollapsibleTrigger>
			<CollapsibleContent className="space-y-3 pb-1">
				<div className="md text-sm break-words">
					<Markdown>{f.detail || "The review gave no details."}</Markdown>
				</div>
				{f.others.length > 0 && (
					<div className="space-y-1.5 border-l-2 pl-3">
						{f.others.toReversed().map((o, i) => (
							<OutcomeLine key={i} repo={repo} set={o} comments={comments} />
						))}
					</div>
				)}
			</CollapsibleContent>
		</Collapsible>
	);
}
