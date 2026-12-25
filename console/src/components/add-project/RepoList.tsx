import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { SectionHeader } from "@feanor/section-header";
import { StatusBadge } from "@feanor/status-badge";
import { EmptyState } from "@/components/blueprint/EmptyState";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { failure } from "@/data/client";
import { type ProjectRepo, projectListQuery } from "@/data/projects";
import { Link } from "@tanstack/react-router";
import { repoParams } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { Loading } from "./Loading";
import { StepError } from "./StepError";

/** Behavior 3: the repositories the App is installed on. Only those with admin can be picked. */
export function RepoList() {
	const list = useQuery(projectListQuery());
	const error = failure(list.error);
	const d = list.data;
	// One installation: its settings page adds repositories to it. Otherwise GitHub asks where.
	const addUrl = d ? (d.installations.length === 1 ? d.installations[0]?.settingsUrl : d.installUrl) : null;
	return (
		<div className="space-y-4 p-6">
			<SectionHeader n={1} title="Pick a repository">
				{d && `${d.repos.length} ${d.repos.length === 1 ? "repository" : "repositories"} in ${d.installations.length} ${d.installations.length === 1 ? "installation" : "installations"}`}
			</SectionHeader>
			<div className="flex flex-wrap items-center gap-3">
				<p className="text-sm text-muted-foreground">
					Repositories the Feanor App is installed on. You need admin on a repository to add it.
				</p>
				{addUrl && (
					<Button asChild variant="outline" size="sm" className="ml-auto">
						<a href={addUrl} target="_blank" rel="noreferrer">
							<Plus className="size-4" /> Add repositories on GitHub
						</a>
					</Button>
				)}
			</div>
			{error && <StepError error={error.message} onRetry={() => list.refetch()} />}
			{!d && !error && <Loading />}
			{d && d.repos.length === 0 && (
				<EmptyState className="h-40 flex-col gap-2">
					<span>The Feanor App isn't installed on any repository you can reach.</span>
					{d.installUrl && (
						<a className="text-link hover:underline" href={d.installUrl} target="_blank" rel="noreferrer">
							Install it on GitHub
						</a>
					)}
				</EmptyState>
			)}
			{d && d.repos.length > 0 && (
				<Card className="gap-0 overflow-hidden py-0">
					{d.repos.map((r) => (
						<RepoRow key={r.repo} repo={r} />
					))}
				</Card>
			)}
		</div>
	);
}

function RepoRow({ repo: r }: { repo: ProjectRepo }) {
	const row = (
		<>
			<span className="min-w-0 flex-1 truncate font-mono text-sm">{r.repo}</span>
			{!r.admin && <span className="text-xs text-muted-foreground">Needs admin</span>}
			<StatusBadge tone={r.linked ? "green" : "grey"}>{r.linked ? "Connected" : "No integration"}</StatusBadge>
		</>
	);
	const cls = "flex items-center gap-3 border-b px-4 py-3 last:border-b-0";
	return r.admin ? (
		<Link to="/add/$owner/$name" params={repoParams(r.repo)} className={cn(cls, "hover:bg-accent/60")}>
			{row}
		</Link>
	) : (
		<div aria-disabled className={cn(cls, "cursor-not-allowed opacity-50")} title="You need admin on this repository to add it">
			{row}
		</div>
	);
}
