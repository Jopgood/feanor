import { Activity as ActivityIcon, ChevronsUpDown, Clock, Factory, FolderPlus, LayoutList, ListTodo, LogOut, Plus, Workflow, Zap } from "lucide-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import type { AllTasks, ApiFailure, Automation, Blueprint, RunRow, Task } from "@/lib/api";
import { usePoll } from "@/lib/poll";
import { ADD, ALL, formatHash, pageFor, parseHash, repoApi, switchTo, visibleRepo, type Route, type View } from "@/lib/route";
import { SIGN_OUT } from "@/lib/session";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarInset,
	SidebarMenu,
	SidebarMenuBadge,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	SidebarRail,
	SidebarTrigger,
} from "@/components/ui/sidebar";
import { AllRepos, NoAccess, NoRepos } from "@/views/AllRepos";
import { Search_, Tasks } from "@/views/Tasks";
import { Automations, BlueprintView, Runs } from "@/views/Tables";

// The Activity view and the data-table blocks load on their own, so the other views' bundle doesn't grow.
const Activity = lazy(() => import("@/views/Activity").then((m) => ({ default: m.Activity })));

/** One client for the app; the Activity view reads `/api/activity` through it. */
const queryClient = new QueryClient();

// Add a project loads on its own, with libsodium, so the other views' bundle doesn't grow.
const AddProject = lazy(() => import("@/views/AddProject"));

const NAV: { id: View; label: string; icon: typeof ListTodo }[] = [
	{ id: "tasks", label: "Tasks", icon: ListTodo },
	{ id: "activity", label: "Activity", icon: ActivityIcon },
	{ id: "blueprint", label: "Blueprint", icon: Workflow },
	{ id: "automations", label: "Automations", icon: Zap },
	{ id: "runs", label: "Runs", icon: Clock },
];

// shadcn's SidebarProvider writes its open state to the sidebar_state cookie; read it back on load.
const initialOpen = () => !/(?:^|; )sidebar_state=false/.test(document.cookie);

/** The route in the address, following back, forward and links. The bare address becomes `#/all`. */
function useRoute(): Route {
	const [route, setRoute] = useState<Route>(() => parseHash(location.hash) ?? ALL);
	useEffect(() => {
		const sync = () => {
			const r = parseHash(location.hash);
			if (!r) history.replaceState(null, "", formatHash(ALL));
			setRoute(r ?? ALL);
		};
		sync();
		window.addEventListener("hashchange", sync);
		return () => window.removeEventListener("hashchange", sync);
	}, []);
	return route;
}

const go = (hash: string) => {
	location.hash = hash;
};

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
	const user = me.data?.user;
	const issue = route.kind === "repo" ? route.issue : null;
	const where = page === "all" ? "All repositories" : page === "add" ? "Add a project" : (repo ?? (route.kind === "repo" ? route.repo : "Not found"));
	const crumb = page === "repo" ? NAV.find((n) => n.id === view)?.label : page === "all" && allView === "activity" ? "Activity" : null;
	const loading = page !== "add" && (page === "loading" || (!active.data && !active.error));

	return (
		<QueryClientProvider client={queryClient}>
		<TooltipProvider>
		<SidebarProvider defaultOpen={initialOpen()} className="h-full min-h-0">
			<Sidebar collapsible="icon">
				<SidebarHeader>
					<SidebarMenu>
						<SidebarMenuItem>
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<SidebarMenuButton size="lg" tooltip={where} aria-label={`Repository: ${where}`}>
										<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
											<Factory className="size-4" />
										</div>
										<div className="grid flex-1 text-left leading-tight">
											<span className="truncate font-semibold">Feanor</span>
											<span className="truncate text-xs text-muted-foreground">{where}</span>
										</div>
										<ChevronsUpDown className="ml-auto size-4" />
									</SidebarMenuButton>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="start" className="min-w-64">
									<DropdownMenuLabel>Repositories</DropdownMenuLabel>
									<DropdownMenuRadioGroup
										value={page === "all" ? "all" : (repo ?? "")}
										onValueChange={(v) => go(switchTo(route, v))}
									>
										<DropdownMenuRadioItem value="all">
											<LayoutList className="size-4" /> All repositories
										</DropdownMenuRadioItem>
										{repos?.map((r) => (
											<DropdownMenuRadioItem key={r} value={r} className="font-mono text-xs">
												{r}
											</DropdownMenuRadioItem>
										))}
									</DropdownMenuRadioGroup>
									{!repos && <DropdownMenuItem disabled>Loading…</DropdownMenuItem>}
									{repos?.length === 0 && (
										<DropdownMenuItem disabled className="whitespace-normal">
											No repositories you can write to are linked yet
										</DropdownMenuItem>
									)}
									<DropdownMenuSeparator />
									<DropdownMenuItem asChild>
										<a href={formatHash(ADD)}>
											<Plus className="size-4" /> Add a project
										</a>
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarHeader>
				<SidebarContent>
					<SidebarGroup>
						<SidebarGroupContent>
							<SidebarMenu>
								<SidebarMenuItem>
									<SidebarMenuButton asChild isActive={page === "all" && allView === "tasks"} tooltip="All repositories">
										<a href={formatHash(ALL)}>
											<LayoutList />
											<span>All repositories</span>
										</a>
									</SidebarMenuButton>
								</SidebarMenuItem>
								<SidebarMenuItem>
									<SidebarMenuButton asChild isActive={page === "all" && allView === "activity"} tooltip="All activity">
										<a href={formatHash({ kind: "all", view: "activity", query: "" })}>
											<ActivityIcon />
											<span>All activity</span>
										</a>
									</SidebarMenuButton>
								</SidebarMenuItem>
								<SidebarMenuItem>
									<SidebarMenuButton asChild isActive={page === "add"} tooltip="Add a project">
										<a href={formatHash(ADD)}>
											<FolderPlus />
											<span>Add a project</span>
										</a>
									</SidebarMenuButton>
								</SidebarMenuItem>
							</SidebarMenu>
						</SidebarGroupContent>
					</SidebarGroup>
					{page === "repo" && repo && (
						<SidebarGroup>
							<SidebarGroupLabel className="font-mono tracking-wider uppercase">{repo.split("/")[1]}</SidebarGroupLabel>
							<SidebarGroupContent>
								<SidebarMenu>
									{NAV.map(({ id, label, icon: Icon }) => (
										<SidebarMenuItem key={id}>
											<SidebarMenuButton asChild isActive={view === id} tooltip={label}>
												<a href={formatHash({ kind: "repo", repo, view: id, issue: null, query: "" })}>
													<Icon />
													<span>{label}</span>
												</a>
											</SidebarMenuButton>
											{id === "tasks" && waiting > 0 && <SidebarMenuBadge aria-label={`${waiting} waiting`}>{waiting}</SidebarMenuBadge>}
										</SidebarMenuItem>
									))}
								</SidebarMenu>
							</SidebarGroupContent>
						</SidebarGroup>
					)}
				</SidebarContent>
				<SidebarFooter>
					<SidebarMenu>
						<SidebarMenuItem>
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<SidebarMenuButton size="lg" tooltip={user ?? "Not signed in"}>
										<div className="flex size-8 items-center justify-center rounded-full bg-sidebar-accent text-xs font-medium">
											{(user ?? "?")[0]?.toUpperCase()}
										</div>
										<div className="grid flex-1 text-left leading-tight">
											<span className="truncate text-sm font-medium">{user ?? "Not signed in"}</span>
											<span className="truncate text-xs text-muted-foreground">
												{user ? "Signed in with GitHub" : "Sign in to act"}
											</span>
										</div>
										<ChevronsUpDown className="ml-auto size-4" />
									</SidebarMenuButton>
								</DropdownMenuTrigger>
								<DropdownMenuContent side="top" align="start" className="min-w-56">
									<DropdownMenuItem asChild>
										<a href={SIGN_OUT}>
											<LogOut className="size-4" /> Sign out
										</a>
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarFooter>
				<SidebarRail />
			</Sidebar>

			<SidebarInset className="min-w-0 overflow-auto">
				<header className="bg-dots flex h-14 shrink-0 items-center justify-between border-b px-4">
					<div className="flex min-w-0 items-center gap-2 text-sm">
						<SidebarTrigger aria-label="Toggle sidebar" />
						<span className="text-muted-foreground">Feanor</span> <span className="mx-1 text-muted-foreground">/</span>
						<span className={crumb ? "truncate font-mono text-xs text-muted-foreground" : "truncate font-mono text-xs tracking-wider uppercase"}>
							{where}
						</span>
						{crumb && (
							<>
								<span className="mx-1 text-muted-foreground">/</span>
								<span className="truncate font-mono text-xs tracking-wider uppercase">{crumb}</span>
							</>
						)}
						{offline && (
							<span className="ml-3 shrink-0 rounded-md bg-status-amber-bg px-2 py-0.5 text-xs text-status-amber-foreground">
								offline, showing last data
							</span>
						)}
					</div>
					<div className="flex shrink-0 items-center gap-3">
						{page === "repo" && view === "tasks" && <Search_ className="hidden w-[220px] md:block" value={query} onChange={setQuery} />}
						<Button disabled title="Not available yet" aria-label="New task">
							<Plus className="size-4" /> <span className="hidden md:inline">New task</span>
						</Button>
					</div>
				</header>
				{page === "repo" && view === "tasks" && (
					<div className="border-b px-4 py-2 md:hidden">
						<Search_ className="w-full" value={query} onChange={setQuery} />
					</div>
				)}

				{banner && page !== "no-access" && page !== "add" && (
					<Alert variant="destructive" className="mx-6 mt-4 w-auto border-status-red-line bg-status-red-wash text-status-red-foreground">
						<AlertDescription className="text-status-red-foreground">{banner.message}</AlertDescription>
					</Alert>
				)}

				{page === "add" && route.kind === "add" && (
					<Suspense
						fallback={
							<div className="flex items-center gap-2 p-6 text-muted-foreground">
								<Spinner /> Loading…
							</div>
						}
					>
						<AddProject repo={route.repo} onChanged={list.refresh} />
					</Suspense>
				)}
				{page === "no-access" && <NoAccess repo={route.kind === "repo" ? route.repo : null} />}
				{page === "all" && allView === "activity" && repos && repos.length > 0 && (
					<Suspense fallback={<Loading />}>
						<div className="min-h-0 flex-1 *:h-full"><Activity key="all" repo={null} repos={repos} /></div>
					</Suspense>
				)}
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
								onSelect={(n) => go(formatHash({ kind: "repo", repo, view: "tasks", issue: n, query: "" }))}
								onError={setActionError}
							/>
						)}
						{view === "activity" && (
							<Suspense fallback={<Loading />}>
								<div className="min-h-0 flex-1 *:h-full"><Activity key={repo} repo={repo} repos={repos ?? []} /></div>
							</Suspense>
						)}
						{view === "blueprint" && blueprint.data && <BlueprintView bp={blueprint.data} />}
						{view === "automations" && automations.data && <Automations automations={automations.data.automations} />}
						{view === "runs" && runs.data && (
							<Runs runs={runs.data.runs} onOpenTask={(n) => go(formatHash({ kind: "repo", repo, view: "tasks", issue: n, query: "" }))} />
						)}
					</>
				)}
				{page !== "no-access" && loading && !(page === "all" && repos?.length === 0) && (
					<div className="flex items-center gap-2 p-6 text-muted-foreground">
						<Spinner /> Loading…
					</div>
				)}
			</SidebarInset>
		</SidebarProvider>
		</TooltipProvider>
		</QueryClientProvider>
	);
}

function Loading() {
	return (
		<div className="flex items-center gap-2 p-6 text-muted-foreground">
			<Spinner /> Loading…
		</div>
	);
}
