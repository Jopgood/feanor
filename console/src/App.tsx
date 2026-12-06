import { ChevronsUpDown, Clock, Factory, ListTodo, LogOut, Plus, Workflow, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import type { ApiFailure, Automation, Blueprint, RunRow, Task } from "@/lib/api";
import { usePoll } from "@/lib/poll";
import { SIGN_OUT } from "@/lib/session";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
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
import { Search_, Tasks } from "@/views/Tasks";
import { Automations, BlueprintView, Runs } from "@/views/Tables";

const NAV = [
	{ id: "tasks", label: "Tasks", icon: ListTodo },
	{ id: "blueprint", label: "Blueprint", icon: Workflow },
	{ id: "automations", label: "Automations", icon: Zap },
	{ id: "runs", label: "Runs", icon: Clock },
] as const;
type View = (typeof NAV)[number]["id"];

const initialView = (): View => (NAV.find((n) => n.id === location.hash.slice(1))?.id ?? "tasks");

// shadcn's SidebarProvider writes its open state to the sidebar_state cookie; read it back on load.
const initialOpen = () => !/(?:^|; )sidebar_state=false/.test(document.cookie);

export default function App() {
	const [view, setView] = useState<View>(initialView);
	const [selected, setSelected] = useState<number | null>(null);
	const [query, setQuery] = useState("");
	const [actionError, setActionError] = useState<ApiFailure | null>(null);

	const tasks = usePoll<{ tasks: Task[] }>("/api/tasks");
	const runs = usePoll<{ runs: RunRow[] }>("/api/runs");
	const blueprint = usePoll<Blueprint>("/api/blueprint");
	const automations = usePoll<{ automations: Automation[] }>("/api/automations");
	const me = usePoll<{ user: string | null; repo: string }>("/api/me");

	useEffect(() => {
		location.hash = view;
	}, [view]);

	const active = { tasks, runs, blueprint, automations }[view];
	const apiError = active.error?.kind === "api" ? active.error : null;
	const offline = [tasks, runs, blueprint, automations].some((p) => p.error?.kind === "offline");
	const banner = actionError ?? apiError;
	const waiting = tasks.data?.tasks.filter((t) => t.status === "waiting").length ?? 0;
	const repo = me.data?.repo ?? "Jopgood/feanor";
	const user = me.data?.user;

	return (
		<TooltipProvider>
		<SidebarProvider defaultOpen={initialOpen()} className="h-full min-h-0">
			<Sidebar collapsible="icon">
				<SidebarHeader>
					<SidebarMenu>
						<SidebarMenuItem>
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<SidebarMenuButton size="lg" tooltip={repo}>
										<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
											<Factory className="size-4" />
										</div>
										<div className="grid flex-1 text-left leading-tight">
											<span className="truncate font-semibold">Feanor</span>
											<span className="truncate text-xs text-muted-foreground">{repo}</span>
										</div>
										<ChevronsUpDown className="ml-auto size-4" />
									</SidebarMenuButton>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="start" className="min-w-56">
									<DropdownMenuLabel>Repositories</DropdownMenuLabel>
									<DropdownMenuItem disabled>{repo}</DropdownMenuItem>
									<DropdownMenuItem disabled>More repositories are not available yet</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarHeader>
				<SidebarContent>
					<SidebarGroup>
						<SidebarGroupLabel className="font-mono tracking-wider uppercase">Factory</SidebarGroupLabel>
						<SidebarGroupContent>
							<SidebarMenu>
								{NAV.map(({ id, label, icon: Icon }) => (
									<SidebarMenuItem key={id}>
										<SidebarMenuButton isActive={view === id} tooltip={label} onClick={() => setView(id)}>
											<Icon />
											<span>{label}</span>
										</SidebarMenuButton>
										{id === "tasks" && waiting > 0 && <SidebarMenuBadge aria-label={`${waiting} waiting`}>{waiting}</SidebarMenuBadge>}
									</SidebarMenuItem>
								))}
							</SidebarMenu>
						</SidebarGroupContent>
					</SidebarGroup>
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
						<span className="truncate font-mono text-xs tracking-wider uppercase">{NAV.find((n) => n.id === view)?.label}</span>
						{offline && (
							<span className="ml-3 shrink-0 rounded-md bg-status-amber-bg px-2 py-0.5 text-xs text-status-amber-foreground">
								offline, showing last data
							</span>
						)}
					</div>
					<div className="flex shrink-0 items-center gap-3">
						{view === "tasks" && <Search_ className="hidden w-[220px] md:block" value={query} onChange={setQuery} />}
						<Button disabled title="Not available yet" aria-label="New task">
							<Plus className="size-4" /> <span className="hidden md:inline">New task</span>
						</Button>
					</div>
				</header>
				{view === "tasks" && (
					<div className="border-b px-4 py-2 md:hidden">
						<Search_ className="w-full" value={query} onChange={setQuery} />
					</div>
				)}

				{banner && (
					<Alert variant="destructive" className="mx-6 mt-4 w-auto border-status-red-line bg-status-red-wash text-status-red-foreground">
						<AlertDescription className="text-status-red-foreground">{banner.message}</AlertDescription>
					</Alert>
				)}

				{view === "tasks" && tasks.data && (
					<Tasks
						tasks={tasks.data.tasks}
						query={query}
						refresh={tasks.refresh}
						selected={selected}
						onSelect={setSelected}
						onError={setActionError}
					/>
				)}
				{view === "blueprint" && blueprint.data && <BlueprintView bp={blueprint.data} />}
				{view === "automations" && automations.data && <Automations automations={automations.data.automations} />}
				{view === "runs" && runs.data && (
					<Runs
						runs={runs.data.runs}
						onOpenTask={(n) => {
							setSelected(n);
							setView("tasks");
						}}
					/>
				)}
				{!active.data && !active.error && <div className="flex items-center gap-2 p-6 text-muted-foreground">
						<Spinner /> Loading…
					</div>}
			</SidebarInset>
		</SidebarProvider>
		</TooltipProvider>
	);
}
