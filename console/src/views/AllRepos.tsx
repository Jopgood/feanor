import { RotateCw, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { SectionHeader } from "@feanor/section-header";
import { EmptyState } from "@/components/blueprint/EmptyState";
import { StatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import type { AllTasks } from "@/data/tasks";
import { ago } from "@/lib/format";
import { Link } from "@tanstack/react-router";
import { repoParams } from "@/lib/routes";

/** The empty repository list: there is nothing to switch to yet. */
export function NoRepos() {
	return (
		<EmptyState className="h-48 flex-col gap-2">
			<span>The Feanor App isn't installed on a repository you can write to yet.</span>
			<Link className="text-link hover:underline" to="/add">
				Add a project
			</Link>
		</EmptyState>
	);
}

/**
 * Tasks across every visible repository that are waiting on you, running or failed, each row
 * labelled by its repository. A repository that failed to load gets its own note with a retry.
 */
export function AllRepos({ data, repos, refresh }: { data: AllTasks; repos: string[]; refresh: () => Promise<unknown> }) {
	const [retrying, setRetrying] = useState<string | null>(null);
	if (repos.length === 0) return <div className="p-6"><NoRepos /></div>;

	async function retry(repo: string) {
		setRetrying(repo);
		try {
			await refresh();
		} finally {
			setRetrying(null);
		}
	}

	const waiting = data.tasks.filter((t) => t.status === "waiting").length;
	return (
		<div className="space-y-3 p-6">
			<SectionHeader n={1} title="Waiting on you and in progress">
				{waiting} waiting · {data.tasks.length} in all · {repos.length} {repos.length === 1 ? "repository" : "repositories"}
			</SectionHeader>
			{data.errors.map((e) => (
				<div
					key={e.repo}
					role="alert"
					className="flex items-center gap-3 rounded-md border border-status-red-line bg-status-red-wash px-4 py-3 text-sm text-status-red-foreground"
				>
					<ShieldAlert className="size-4 shrink-0" />
					<div className="min-w-0 flex-1">
						<div className="font-medium">
							Couldn't load <span className="font-mono">{e.repo}</span>
						</div>
						<div className="truncate text-xs">{e.message}</div>
					</div>
					<Button variant="outline" size="sm" disabled={retrying !== null} onClick={() => retry(e.repo)}>
						{retrying === e.repo ? <Spinner /> : <RotateCw className="size-3.5" />} Retry
					</Button>
				</div>
			))}
			<Card className="overflow-hidden">
				{data.tasks.length === 0 && <EmptyState className="m-3">Nothing is waiting on you or running.</EmptyState>}
				{data.tasks.map((t) => (
					<Link
						key={`${t.repo}#${t.issue}`}
						to="/r/$owner/$name/tasks/$issue"
						params={{ ...repoParams(t.repo), issue: t.issue }}
						className="block border-b px-4 py-3 last:border-b-0 hover:bg-accent/60"
					>
						<div className="mb-1.5 flex items-center gap-2 text-xs text-muted-foreground">
							<span className="rounded-sm bg-accent px-1.5 py-0.5 font-mono text-foreground">{t.repo}</span>
							<span className="font-mono">#{t.issue}</span>
							<StatusBadge status={t.status} />
							<span className="ml-auto">{ago(t.updatedAt)}</span>
						</div>
						<div className="font-medium leading-snug">{t.title}</div>
						<div className="mt-1.5 text-xs text-muted-foreground">
							{t.origin.name} · {t.stage} stage
							{t.status === "failed" && t.error && <> · {t.error.split("\n")[0]}</>}
						</div>
					</Link>
				))}
			</Card>
		</div>
	);
}

/** An address naming a repository that doesn't exist, isn't linked, or isn't yours to write to. */
export function NoAccess({ repo }: { repo: string | null }) {
	return (
		<div className="p-6">
			<EmptyState className="h-48 flex-col gap-2">
				<span className="text-sm font-medium text-foreground">Not found or no access</span>
				<span>
					{repo ? (
						<>
							<span className="font-mono">{repo}</span> isn't a repository you can write to with the Feanor App installed.
						</>
					) : (
						"This address isn't a page of the console."
					)}
				</span>
				<span>
					Pick one in the switcher, or{" "}
					<Link className="text-link hover:underline" to="/all">
						see all repositories
					</Link>
					.
				</span>
			</EmptyState>
		</div>
	);
}
