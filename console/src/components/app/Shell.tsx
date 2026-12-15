// The root route's component: the providers, the sidebar and header, and the matched route below
// them (or the not-found page). It polls the session and the repository list for every route.
import { QueryClientProvider } from "@tanstack/react-query";
import { Outlet, useParams } from "@tanstack/react-router";
import { NuqsAdapter } from "nuqs/adapters/tanstack-router";
import { useCallback, useMemo, useState } from "react";
import { AppHeader } from "@/components/app/AppHeader";
import { AppSidebar } from "@/components/app/AppSidebar";
import { NAV } from "@/components/app/nav";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NO_STATUS, ReposContext, type Shell as ShellValue, ShellContext, type ShellStatus } from "@/hooks/use-repos";
import { useWhere } from "@/hooks/use-where";
import { usePoll } from "@/lib/poll";
import { queryClient } from "@/lib/query-client";
import { findRepo } from "@/lib/routes";

// shadcn's SidebarProvider writes its open state to the sidebar_state cookie; read it back on load.
const initialOpen = () => !/(?:^|; )sidebar_state=false/.test(document.cookie);

export function Shell() {
	const me = usePoll<{ user: string | null }>("/api/me");
	const list = usePoll<{ repos: string[] }>("/api/repos");
	const repos = list.data?.repos ?? null;
	const [status, setStatus] = useState<ShellStatus>(NO_STATUS);
	const [query, setQuery] = useState("");
	const report = useCallback((s: ShellStatus) => setStatus(s), []);

	const [lost, setLost] = useState(false);
	const matched = useWhere();
	const { scope, view } = lost ? { scope: null, view: null } : matched;
	const { owner, name } = useParams({ strict: false });
	const named = scope === "repo" && owner && name ? `${owner}/${name}` : null;
	const found = named && owner && name && repos ? findRepo(repos, owner, name) : null;
	// The repository the views show: in the list, and not hidden since.
	const repo = found && !status.noAccess ? found : null;
	const where = scope === "all" ? "All repositories" : scope === "add" ? "Add a project" : (repo ?? named ?? "Not found");
	const crumb = repo ? NAV.find((n) => n.id === view)?.label : scope === "all" && view === "activity" ? "Activity" : null;
	const offline = status.offline || list.error?.kind === "offline";

	const reposValue = useMemo(() => ({ repos, error: list.error, refresh: list.refresh }), [repos, list.error, list.refresh]);
	const shell = useMemo<ShellValue>(() => ({ report, setLost, query, setQuery }), [report, query]);

	return (
		<QueryClientProvider client={queryClient}>
			<TooltipProvider>
				<NuqsAdapter>
					<ReposContext.Provider value={reposValue}>
						<ShellContext.Provider value={shell}>
							<SidebarProvider defaultOpen={initialOpen()} className="h-full min-h-0">
								<AppSidebar where={{ scope, view }} label={where} repo={repo} repos={repos} waiting={status.waiting} user={me.data?.user} />
								<SidebarInset className="min-w-0 overflow-auto">
									<AppHeader where={where} crumb={crumb} offline={offline} search={repo && view === "tasks" ? { query, setQuery } : null} />
									<Outlet />
								</SidebarInset>
							</SidebarProvider>
						</ShellContext.Provider>
					</ReposContext.Provider>
				</NuqsAdapter>
			</TooltipProvider>
		</QueryClientProvider>
	);
}
