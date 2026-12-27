import { useQuery } from "@tanstack/react-query";
import { CommentItem } from "@/components/reviews/CommentItem";
import { FindingItem } from "@/components/reviews/FindingItem";
import { Separator } from "@/components/ui/separator";
import { failure } from "@/data/client";
import { taskReviewsQuery } from "@/data/reviews";

/** What the reviews of a task's pull request found, and the comments people left on it (behavior 19). A task without either shows nothing. */
export function TaskReviews({ repo, issue }: { repo: string; issue: number }) {
	const { data, error } = useQuery(taskReviewsQuery(repo, issue));
	const failed = failure(error);
	if (!data) return failed ? <p className="border-t px-5 py-3 text-sm text-muted-foreground">Couldn't load the findings: {failed.message}</p> : null;
	const { pulls, findings, comments } = data;
	if (!pulls.length && !comments.length) return null;
	return (
		<>
			<Separator />
			{pulls.length > 0 && (
				<section className="space-y-3 p-5" aria-label="Findings">
					<h3 className="text-sm font-semibold">Findings</h3>
					{findings.length === 0 && <p className="text-sm text-muted-foreground">No confirmed findings.</p>}
					<div role="list" className="space-y-2">
						{findings.map((f) => (
							<FindingItem key={`${f.review_id}/${f.seq}`} repo={repo} issue={issue} finding={f} pull={pulls.find((p) => p.pr === f.pr)?.state ?? "open"} showPull={pulls.length > 1} comments={comments} />
						))}
					</div>
				</section>
			)}
			{comments.length > 0 && (
				<section className="space-y-3 p-5 not-first:pt-0" aria-label="Review comments">
					<h3 className="text-sm font-semibold">Review comments</h3>
					<div role="list" className="space-y-2">
						{comments.map((c) => (
							<CommentItem key={`${c.kind}/${c.github_id}`} repo={repo} comment={c} about={findings.find((f) => f.review_id === c.finding?.review_id && f.seq === c.finding.seq)?.title ?? null} />
						))}
					</div>
				</section>
			)}
		</>
	);
}
