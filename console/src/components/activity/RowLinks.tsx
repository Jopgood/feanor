import { Link } from "@tanstack/react-router";
import { ExternalLink, Filter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePullRequest } from "@/data/pull-requests";
import { apiRepo, rowLinks } from "@/lib/activity-links";
import { repoParams } from "@/lib/routes";
import type { ActivityRow, FilterState } from "@/lib/activity-schema";
import { useFilterActions } from "@/lib/store/hooks/useFilterActions";
import { CLEARED } from "./constants";

/** The row's links (the Actions run, the tracking issue, the pull request, the task), and "Show this task" unless it is in that task's timeline. */
export function RowLinks({ row, scoped, timeline, repos }: { row: ActivityRow; scoped: boolean; timeline: boolean; repos: readonly string[] }) {
	const { setFilters } = useFilterActions<FilterState>();
	const repo = apiRepo(row.repo, repos);
	const issue = row.issue ?? null;
	const pr = usePullRequest(repo, issue);
	const items = rowLinks(row, repo, pr);

	return (
		<div className="mt-4 space-y-3 border-t pt-4">
			<p className="text-sm font-medium">Links</p>
			{items.length === 0 ? (
				<p className="text-sm text-muted-foreground">This row isn't tied to a task yet.</p>
			) : (
				<dl className="space-y-2 text-sm">
					{items.map((i) => (
						<div key={i.label} className="flex items-center justify-between gap-4">
							<dt className="shrink-0 text-muted-foreground">{i.label}</dt>
							<dd className="min-w-0 truncate font-mono text-xs">
								{i.task ? (
									<Link
										className="inline-flex items-center gap-1 text-link hover:underline"
										to="/r/$owner/$name/tasks/$issue"
										params={{ ...repoParams(i.task.repo), issue: i.task.issue }}
									>
										<span className="truncate">{i.value}</span>
									</Link>
								) : i.href ? (
									<a className="inline-flex items-center gap-1 text-link hover:underline" href={i.href} target="_blank" rel="noreferrer">
										<span className="truncate">{i.value}</span>
										<ExternalLink className="size-3 shrink-0" />
									</a>
								) : (
									i.value
								)}
							</dd>
						</div>
					))}
				</dl>
			)}
			{!timeline && issue !== null && row.repo && (
				<Button
					variant="outline"
					size="sm"
					className="w-full"
					onClick={() => setFilters({ ...CLEARED, issue, ...(scoped ? {} : { repo: [row.repo] }), live: false })}
				>
					<Filter className="size-4" /> Show this task
				</Button>
			)}
		</div>
	);
}
