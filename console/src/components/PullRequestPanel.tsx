import { GitPullRequest } from "lucide-react";
import { useState } from "react";
import { StatusBadge as ToneBadge, type Tone } from "@feanor/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { sendReview, type ApiFailure, type CheckState, type PullRequestView } from "@/lib/api";
import { usePoll } from "@/lib/poll";
import { repoApi } from "@/lib/api-paths";

const PR_STATE = {
	draft: { label: "Draft", tone: "grey" },
	ready: { label: "Ready for review", tone: "green" },
	merged: { label: "Merged", tone: "blue" },
	closed: { label: "Closed", tone: "red" },
} as const satisfies Record<string, { label: string; tone: Tone }>;

const CHECK: Record<CheckState, { label: string; tone: Tone }> = {
	passed: { label: "Passed", tone: "green" },
	failed: { label: "Failed", tone: "red" },
	pending: { label: "Running", tone: "blue" },
	held: { label: "Held for approval", tone: "amber" },
};

/** A task's pull request at a glance. Renders nothing until the task has one. */
export function PullRequestPanel({
	repo,
	issue,
	onError,
	refreshTask,
}: {
	repo: string;
	issue: number;
	onError: (e: ApiFailure | null) => void;
	refreshTask: () => void;
}) {
	const { data, error, refresh } = usePoll<PullRequestView>(repoApi(repo, "tasks", issue, "pr"));
	const [busy, setBusy] = useState(false);
	const [sent, setSent] = useState<number | null>(null);

	if (!data) {
		return error ? <p className="border-t px-5 py-3 text-sm text-muted-foreground">Couldn't load the pull request: {error.message}</p> : null;
	}
	if (!data.pr) return null;
	const { pr, checks, held, threads, review } = data;
	const state = PR_STATE[pr.state];
	const open = pr.state === "draft" || pr.state === "ready";
	const resend = review !== null && sent === review.id;

	async function send() {
		if (!review) return;
		if (resend && !window.confirm("This review was already sent. Send it again?")) return;
		setBusy(true);
		onError(null);
		try {
			await sendReview(repo, issue);
			setSent(review.id);
			refreshTask();
			refresh();
		} catch (e) {
			onError(e as ApiFailure);
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			<Separator />
			<section className="space-y-4 p-5" aria-label="Pull request">
				<div className="flex items-start justify-between gap-4">
					<div className="min-w-0">
						<div className="flex flex-wrap items-center gap-2">
							<GitPullRequest className="size-4 text-muted-foreground" />
							<a className="font-semibold text-link hover:underline" href={pr.url} target="_blank" rel="noreferrer">
								{pr.title} <span className="font-mono font-normal text-muted-foreground">#{pr.number}</span>
							</a>
							<ToneBadge tone={state.tone}>{state.label}</ToneBadge>
						</div>
						<p className="mt-1 text-xs text-muted-foreground">
							{pr.files} {pr.files === 1 ? "file" : "files"} changed ·{" "}
							<span className="font-mono text-status-green-foreground">+{pr.additions}</span>{" "}
							<span className="font-mono text-status-red-foreground">−{pr.deletions}</span>
						</p>
					</div>
					<div className="flex shrink-0 flex-col items-end gap-1">
						<Button
							size="sm"
							disabled={busy || !review || !open || pr.fork}
							onClick={send}
							title={review ? undefined : "Nobody has submitted a review yet"}
						>
							Send review to factory
						</Button>
						<span className="text-xs text-muted-foreground">
							{review ? (
								<>
									Latest review: <a className="hover:underline" href={review.url} target="_blank" rel="noreferrer">{review.reviewer}, {review.state.replace("_", " ")}</a>
									{resend && " (sent)"}
								</>
							) : (
								"No review to send yet"
							)}
						</span>
					</div>
				</div>

				{held > 0 && (
					<div className="rounded-lg border border-status-amber bg-status-amber-bg text-status-amber-foreground p-3 text-sm">
						<span className="font-medium">
							{held} {held === 1 ? "check is" : "checks are"} held for approval.
						</span>{" "}
						Approve the run on GitHub to start {held === 1 ? "it" : "them"}:{" "}
						{checks.filter((c) => c.state === "held" && c.url).map((c, i) => (
							<a key={i} className="mr-2 text-link hover:underline" href={c.url!} target="_blank" rel="noreferrer">
								Approve {c.name}
							</a>
						))}
					</div>
				)}

				<div className="grid gap-4 md:grid-cols-2">
					<div>
						<h3 className="mb-2 text-sm font-semibold">Checks</h3>
						{checks.length === 0 && <p className="text-sm text-muted-foreground">No checks yet.</p>}
						<ul className="space-y-1.5">
							{checks.map((c, i) => (
								<li key={i} className="flex items-center justify-between gap-2 text-sm">
									{c.url ? (
										<a className="truncate hover:underline" href={c.url} target="_blank" rel="noreferrer">{c.name}</a>
									) : (
										<span className="truncate">{c.name}</span>
									)}
									<ToneBadge tone={CHECK[c.state].tone}>{CHECK[c.state].label}</ToneBadge>
								</li>
							))}
						</ul>
					</div>
					<div>
						<h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
							Open review threads <Badge variant="outline">{threads.open}</Badge>
						</h3>
						{threads.open === 0 && <p className="text-sm text-muted-foreground">No open threads.</p>}
						<ul className="space-y-2">
							{threads.latest.map((c, i) => (
								<li key={i} className="text-sm">
									<a className="block hover:underline" href={c.url} target="_blank" rel="noreferrer">
										<span className="font-mono text-xs text-muted-foreground">
											{c.path ?? "general"}
											{c.line ? `:${c.line}` : ""}
										</span>
										<span className="line-clamp-2 break-words">
											<span className="font-medium">{c.author}</span> {c.body}
										</span>
									</a>
								</li>
							))}
						</ul>
					</div>
				</div>
			</section>
		</>
	);
}
