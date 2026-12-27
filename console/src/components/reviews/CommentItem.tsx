import Markdown from "react-markdown";
import { StatusBadge as ToneBadge } from "@feanor/status-badge";
import { CommitLink } from "@/components/reviews/CommitLink";
import { TraceOrWhy } from "@/components/TraceLink";
import type { ReviewComment } from "@/data/reviews";
import { ago } from "@/lib/format";

/** A person's comment on the pull request, the finding it is about, and what a run did about it. */
export function CommentItem({ repo, comment: c, about }: { repo: string; comment: ReviewComment; about: string | null }) {
	return (
		<div role="listitem" className="space-y-2 rounded-md border px-4 py-3 text-sm">
			<div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
				<span className="font-medium text-foreground">{c.author}</span>
				{c.path ? (
					<span className="font-mono text-xs break-all">
						{c.path}
						{c.line === null ? "" : `:${c.line}`}
					</span>
				) : (
					<span>{c.kind === "review" ? "review summary" : "comment"}</span>
				)}
				<span>· {ago(new Date(c.created_at).toISOString())}</span>
				<a className="text-link hover:underline" href={c.url} target="_blank" rel="noreferrer">
					Open on GitHub
				</a>
			</div>
			{about && <p className="text-muted-foreground">About “{about}”</p>}
			<div className="md break-words">
				<Markdown>{c.body}</Markdown>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				{c.answer ? (
					<>
						<ToneBadge tone={c.answer.result === "changed" ? "green" : "grey"}>{c.answer.result === "changed" ? "Changed" : "Not changed"}</ToneBadge>
						{c.answer.note && <span className="min-w-0 break-words">{c.answer.note}</span>}
						{c.answer.commit_sha && <CommitLink repo={repo} sha={c.answer.commit_sha} />}
						<TraceOrWhy repo={repo} trace={c.answer.trace} of="comment's" />
					</>
				) : (
					<span className="text-muted-foreground">No run has handled this comment.</span>
				)}
			</div>
		</div>
	);
}
