import { Clock, Factory, ListTodo, Plus, Workflow, Zap, ChevronsUpDown } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import type { ApiFailure, Automation, Blueprint, RunRow, Task } from "@/lib/api";
import { usePoll } from "@/lib/poll";
import { cn } from "@/lib/utils";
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
		<div className="flex h-full">
			<aside className="flex w-[258px] shrink-0 flex-col border-r bg-sidebar">
				<div className="flex items-center gap-3 p-4">
					<div className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
						<Factory className="size-4" />
					</div>
					<div className="min-w-0 flex-1 leading-tight">
						<div className="font-semibold text-link">Feanor</div>
						<div className="truncate text-xs text-muted-foreground">{repo}</div>
					</div>
					<ChevronsUpDown className="size-4 text-muted-foreground" aria-label="Repository switcher (not available yet)" />
				</div>
				<div className="px-4 pt-3 pb-2 text-xs text-muted-foreground">Factory</div>
				<nav className="space-y-1 px-2">
					{NAV.map(({ id, label, icon: Icon }) => (
						<Button
							key={id}
							variant="ghost"
							onClick={() => setView(id)}
							className={cn("w-full justify-start gap-3 px-3", view === id && "bg-accent font-medium")}
						>
							<Icon className="size-4" />
							{label}
							{id === "tasks" && waiting > 0 && (
								<span className="ml-auto rounded-md border bg-background px-1.5 text-xs">{waiting}</span>
							)}
						</Button>
					))}
				</nav>
				<div className="mt-auto flex items-center gap-3 border-t p-4">
					<div className="flex size-8 items-center justify-center rounded-full bg-accent text-xs font-medium">
						{(user ?? "?")[0]?.toUpperCase()}
					</div>
					<div className="min-w-0 leading-tight">
						<div className="truncate text-sm font-medium">{user ?? "Not signed in"}</div>
						<div className="truncate text-xs text-muted-foreground">
							{user ? "Local console" : "Set CONSOLE_USER to act"}
						</div>
					</div>
				</div>
			</aside>

			<main className="flex min-w-0 flex-1 flex-col overflow-auto">
				<header className="flex h-14 shrink-0 items-center justify-between border-b px-6">
					<div className="text-sm">
						<span className="text-muted-foreground">Feanor</span> <span className="mx-1 text-muted-foreground">/</span>
						<span className="font-medium">{NAV.find((n) => n.id === view)?.label}</span>
						{offline && (
							<span className="ml-3 rounded-md bg-status-amber-bg px-2 py-0.5 text-xs text-status-amber-foreground">
								offline, showing last data
							</span>
						)}
					</div>
					<div className="flex items-center gap-3">
						{view === "tasks" && <Search_ value={query} onChange={setQuery} />}
						<Button disabled title="Not available yet">
							<Plus className="size-4" /> New task
						</Button>
					</div>
				</header>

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
			</main>
		</div>
	);
}
