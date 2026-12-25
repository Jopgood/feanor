// The root route's component: the providers, the sidebar and header, and the matched route below
// them (or the not-found page). It polls the session and the repository list for every route.
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Outlet, useParams } from "@tanstack/react-router";
import { NuqsAdapter } from "nuqs/adapters/tanstack-router";
import { useCallback, useMemo, useState } from "react";
import { AppHeader } from "@/components/app/AppHeader";
import { AppSidebar } from "@/components/app/AppSidebar";
import { NAV } from "@/components/app/nav";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { meQuery } from "@/data/me";
import { useRepos } from "@/data/repos";
import { NO_STATUS, type Shell as ShellValue, ShellContext, type ShellStatus } from "@/hooks/use-repos";
import { useWhere } from "@/hooks/use-where";
import { queryClient } from "@/lib/query-client";
import { findRepo } from "@/lib/routes";

// shadcn's SidebarProvider writes its open state to the sidebar_state cookie; read it back on load.
const initialOpen = () => !/(?:^|; )sidebar_state=false/.test(document.cookie);

/** The root route's component: the query client's provider around the shell. */
export function Shell() {
	return (
		<QueryClientProvider client={queryClient}>
			<ShellBody />
		</QueryClientProvider>
	);
}

function ShellBody() {
	const me = useQuery(meQuery());
	const list = useRepos();
	const repos = list.repos;
	const [status, setStatus] = useState<ShellStatus>(NO_STATUS);
	const [query, setQuery] = useState("");
	const report = useCallback((s: ShellStatus) => setStatus(s), []);

	const [lost, setLost] = useState(false);
	const matched = useWhere();
	const { scope, view, crumb: page } = lost ? { scope: null, view: null, crumb: null } : matched;
	const { owner, name } = useParams({ strict: false });
	const named = scope === "repo" && owner && name ? `${owner}/${name}` : null;
	const found = named && owner && name && repos ? findRepo(repos, owner, name) : null;
	// The repository the views show: in the list, and not hidden since.
	const repo = found && !status.noAccess ? found : null;
	const where = scope === "all" ? "All repositories" : scope === "add" ? "Add a project" : (repo ?? named ?? "Not found");
	const crumb = repo ? (page ?? NAV.find((n) => n.id === view)?.label) : scope === "all" && view === "activity" ? "Activity" : null;
	const offline = status.offline || list.error?.kind === "offline";

	const shell = useMemo<ShellValue>(() => ({ report, setLost, query, setQuery }), [report, query]);

	return (
		<TooltipProvider>
			<NuqsAdapter>
				<ShellContext.Provider value={shell}>
					<SidebarProvider defaultOpen={initialOpen()} className="h-full min-h-0">
						<AppSidebar where={{ scope, view, crumb: page }} label={where} repo={repo} repos={repos} waiting={status.waiting} user={me.data?.user} />
						<SidebarInset className="min-w-0 overflow-auto">
							<AppHeader where={where} crumb={crumb} offline={offline} search={repo && view === "tasks" ? { query, setQuery } : null} repo={repo} />
							<Outlet />
						</SidebarInset>
					</SidebarProvider>
				</ShellContext.Provider>
			</NuqsAdapter>
		</TooltipProvider>
	);
}
