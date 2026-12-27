import { CommitLink } from "@/components/reviews/CommitLink";
import { TraceOrWhy } from "@/components/TraceLink";
import type { OutcomeSet, ReviewComment } from "@/data/reviews";
import { ago } from "@/lib/format";
import { OUTCOME, setBy } from "@/lib/reviews";

/** One outcome: what it was set to, by whom or what, when, and what it was based on. */
export function OutcomeLine({ repo, set, comments }: { repo: string; set: OutcomeSet; comments: ReviewComment[] }) {
	const reply = comments.find((c) => c.kind === set.comment?.kind && c.github_id === set.comment.github_id);
	return (
		<div className="text-sm">
			<div className="flex flex-wrap gap-x-1.5 text-muted-foreground">
				<span>
					<span className="text-foreground">{OUTCOME[set.outcome].label}</span> {setBy(set)}
				</span>
				<span>· {ago(new Date(set.created_at).toISOString())}</span>
				{set.commit_sha && (
					<span>
						· <CommitLink repo={repo} sha={set.commit_sha} />
					</span>
				)}
				{reply && (
					<span>
						·{" "}
						<a className="text-link hover:underline" href={reply.url} target="_blank" rel="noreferrer">
							Open reply
						</a>
					</span>
				)}
				{set.trace.id && (
					<span>
						· <TraceOrWhy repo={repo} trace={set.trace} of="outcome's" />
					</span>
				)}
			</div>
			{set.note && <p className="mt-0.5 break-words whitespace-pre-wrap">{set.note}</p>}
		</div>
	);
}
