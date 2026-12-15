import { QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";
import { ActivityPage } from "@/components/app/ActivityPage";
import { AppHeader } from "@/components/app/AppHeader";
import { AppSidebar } from "@/components/app/AppSidebar";
import { Loading } from "@/components/app/Loading";
import { NAV } from "@/components/app/nav";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { go, useRoute } from "@/hooks/use-route";
import type { AllTasks, ApiFailure, Automation, Blueprint, RunRow, Task } from "@/lib/api";
import { usePoll } from "@/lib/poll";
import { queryClient } from "@/lib/query-client";
import { formatHash, pageFor, repoApi, visibleRepo } from "@/lib/route";
import { AllRepos, NoAccess, NoRepos } from "@/views/AllRepos";
import { Tasks } from "@/views/Tasks";
import { Automations, BlueprintView, Runs } from "@/views/Tables";

// Add a project loads on its own, with libsodium, so the other views' bundle doesn't grow.
const AddProject = lazy(() => import("@/views/AddProject"));

// shadcn's SidebarProvider writes its open state to the sidebar_state cookie; read it back on load.
const initialOpen = () => !/(?:^|; )sidebar_state=false/.test(document.cookie);

export default function App() {
	const route = useRoute();
	const [query, setQuery] = useState("");
	const [actionError, setActionError] = useState<ApiFailure | null>(null);

	const me = usePoll<{ user: string | null }>("/api/me");
	const list = usePoll<{ repos: string[] }>("/api/repos");
	const repos = list.data?.repos ?? null;
	const repo = visibleRepo(route, repos ?? []);
	const view = route.kind === "repo" ? route.view : null;
	const allView = route.kind === "all" ? route.view : null;

	// Every view reads the repository in the address, never a constant.
	const at = (...rest: string[]) => (repo ? repoApi(repo, ...rest) : null);
	const tasks = usePoll<{ tasks: Task[] }>(at("tasks"));
	const runs = usePoll<{ runs: RunRow[] }>(at("runs"));
	const blueprint = usePoll<Blueprint>(at("blueprint"));
	const automations = usePoll<{ automations: Automation[] }>(at("automations"));
	const all = usePoll<AllTasks>(allView === "tasks" ? "/api/tasks?scope=all" : null);

	useEffect(() => setActionError(null), [repo, view]);

	const scoped = [tasks, runs, blueprint, automations];
	// A repository hidden after the list loaded answers 404 on its own routes.
	const hidden = scoped.some((p) => p.error?.status === 404);
	const page = hidden ? "no-access" : pageFor(route, repos);
	// The Activity view loads its own rows; until then it waits on the repository list.
	const activity = view === "activity" || allView === "activity";
	const active = activity ? list : page === "all" ? all : page === "repo" && view ? { tasks, runs, blueprint, automations }[view] : list;
	const apiError = active.error?.kind === "api" ? active.error : list.error?.kind === "api" ? list.error : null;
	const offline = [list, all, ...scoped].some((p) => p.error?.kind === "offline");
	const banner = actionError ?? apiError;
	const waiting = tasks.data?.tasks.filter((t) => t.status === "waiting").length ?? 0;
	const issue = route.kind === "repo" ? route.issue : null;
	const where = page === "all" ? "All repositories" : page === "add" ? "Add a project" : (repo ?? (route.kind === "repo" ? route.repo : "Not found"));
	const crumb = page === "repo" ? NAV.find((n) => n.id === view)?.label : page === "all" && allView === "activity" ? "Activity" : null;
	const loading = page !== "add" && (page === "loading" || (!active.data && !active.error));
	const openTask = (r: string, n: number) => go(formatHash({ kind: "repo", repo: r, view: "tasks", issue: n, query: "" }));

	return (
		<QueryClientProvider client={queryClient}>
			<TooltipProvider>
				<SidebarProvider defaultOpen={initialOpen()} className="h-full min-h-0">
					<AppSidebar route={route} page={page} repo={repo} repos={repos} view={view} allView={allView} where={where} waiting={waiting} user={me.data?.user} />

					<SidebarInset className="min-w-0 overflow-auto">
						<AppHeader where={where} crumb={crumb} offline={offline} search={page === "repo" && view === "tasks" ? { query, setQuery } : null} />

						{banner && page !== "no-access" && page !== "add" && (
							<Alert variant="destructive" className="mx-6 mt-4 w-auto border-status-red-line bg-status-red-wash text-status-red-foreground">
								<AlertDescription className="text-status-red-foreground">{banner.message}</AlertDescription>
							</Alert>
						)}

						{page === "add" && route.kind === "add" && (
							<Suspense fallback={<Loading />}>
								<AddProject repo={route.repo} onChanged={list.refresh} />
							</Suspense>
						)}
						{page === "no-access" && <NoAccess repo={route.kind === "repo" ? route.repo : null} />}
						{page === "all" && allView === "activity" && repos && repos.length > 0 && <ActivityPage repo={null} repos={repos} />}
						{page === "all" && allView === "tasks" && all.data && repos && <AllRepos data={all.data} repos={repos} refresh={all.refresh} />}
						{page === "all" && repos?.length === 0 && !all.data && (
							<div className="p-6">
								<NoRepos />
							</div>
						)}
						{page === "repo" && repo && (
							<>
								{view === "tasks" && tasks.data && (
									<Tasks
										key={repo}
										repo={repo}
										tasks={tasks.data.tasks}
										query={query}
										refresh={tasks.refresh}
										selected={issue}
										onSelect={(n) => openTask(repo, n)}
										onError={setActionError}
									/>
								)}
								{view === "activity" && <ActivityPage repo={repo} repos={repos ?? []} />}
								{view === "blueprint" && blueprint.data && <BlueprintView bp={blueprint.data} />}
								{view === "automations" && automations.data && <Automations automations={automations.data.automations} />}
								{view === "runs" && runs.data && <Runs runs={runs.data.runs} onOpenTask={(n) => openTask(repo, n)} />}
							</>
						)}
						{page !== "no-access" && loading && !(page === "all" && repos?.length === 0) && <Loading />}
					</SidebarInset>
				</SidebarProvider>
			</TooltipProvider>
		</QueryClientProvider>
	);
}
