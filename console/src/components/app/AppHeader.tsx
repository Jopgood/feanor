import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Search_ } from "@/views/Tasks";

/** The header: the breadcrumb, the offline note, the task search (Tasks only), and New task. */
export function AppHeader({
	where,
	crumb,
	offline,
	search,
}: {
	where: string;
	crumb: string | null | undefined;
	offline: boolean;
	/** The task search, on the Tasks view only. */
	search: { query: string; setQuery: (q: string) => void } | null;
}) {
	return (
		<>
			<header className="bg-dots flex h-14 shrink-0 items-center justify-between border-b px-4">
				<div className="flex min-w-0 items-center gap-2 text-sm">
					<SidebarTrigger aria-label="Toggle sidebar" />
					<span className="text-muted-foreground">Feanor</span> <span className="mx-1 text-muted-foreground">/</span>
					<span className={crumb ? "truncate font-mono text-xs text-muted-foreground" : "truncate font-mono text-xs tracking-wider uppercase"}>{where}</span>
					{crumb && (
						<>
							<span className="mx-1 text-muted-foreground">/</span>
							<span className="truncate font-mono text-xs tracking-wider uppercase">{crumb}</span>
						</>
					)}
					{offline && (
						<span className="ml-3 shrink-0 rounded-md bg-status-amber-bg px-2 py-0.5 text-xs text-status-amber-foreground">offline, showing last data</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-3">
					{search && <Search_ className="hidden w-[220px] md:block" value={search.query} onChange={search.setQuery} />}
					<Button disabled title="Not available yet" aria-label="New task">
						<Plus className="size-4" /> <span className="hidden md:inline">New task</span>
					</Button>
				</div>
			</header>
			{search && (
				<div className="border-b px-4 py-2 md:hidden">
					<Search_ className="w-full" value={search.query} onChange={search.setQuery} />
				</div>
			)}
		</>
	);
}
