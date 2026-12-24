import { Link } from "@tanstack/react-router";
import { ArrowRight, ExternalLink, Filter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePullRequest } from "@/data/pull-requests";
import { apiRepo, rowLinks, rowTask, rowTrace } from "@/lib/activity-links";
import { repoParams } from "@/lib/routes";
import type { ActivityRow, FilterState } from "@/lib/activity-schema";
import { useFilterActions } from "@/lib/store/hooks/useFilterActions";
import { CLEARED } from "./constants";

/** "Open task": the row's task in the console, on its Activity tab. Nothing when the row has no task. */
export function OpenTask({ row, repos }: { row: ActivityRow; repos: readonly string[] }) {
	const task = rowTask(row, repos);
	if (!task) return null;
	return (
		<Button asChild size="sm" className="mb-4 w-full">
			<Link to="/r/$owner/$name/tasks/$issue/activity" params={{ ...repoParams(task.repo), issue: task.issue }} search={{}}>
				Open task <span className="font-mono">#{task.issue}</span> <ArrowRight className="size-4" />
			</Link>
		</Button>
	);
}

/** "Open trace": what happened inside a finished stage. Nothing on any other row, or when its trace isn't stored. */
export function OpenTrace({ row, repos }: { row: ActivityRow; repos: readonly string[] }) {
	const found = rowTrace(row, repos);
	if (!found) return null;
	return (
		<Button asChild size="sm" variant="outline" className="mb-4 w-full">
			<Link to="/r/$owner/$name/traces/$trace" params={{ ...repoParams(found.repo), trace: found.trace }} search={{}}>
				Open trace <ArrowRight className="size-4" />
			</Link>
		</Button>
	);
}

/** The row's links (the Actions run, the tracking issue, the pull request, the integration's task), and "Filter to this task" unless it is in that task's timeline. */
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
								{i.href ? (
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
					<Filter className="size-4" /> Filter to this task
				</Button>
			)}
		</div>
	);
}
