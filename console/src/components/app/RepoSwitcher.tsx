import { ChevronsUpDown, Factory, LayoutList, Plus } from "lucide-react";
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
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import type { Where } from "@/hooks/use-where";
import { switchTarget } from "@/lib/routes";

/** The sidebar's header: where you are, and a menu to switch repository or add a project. */
export function RepoSwitcher({
	where,
	label,
	value,
	repos,
}: {
	where: Where;
	/** Where you are, in words. */
	label: string;
	/** The radio item that is on: `all`, or the repository. */
	value: string;
	repos: string[] | null;
}) {
	const navigate = useNavigate();
	const search = useLocation({ select: (l) => l.search });

	/** One history entry to the target (behavior 5); the router replaces instead when it is the same address. */
	function switchTo(target: string) {
		const t = switchTarget({ ...where, search }, target);
		if (!t.repo) return t.view === "activity" ? navigate({ to: "/all/activity", search: t.search ?? {} }) : navigate({ to: "/all" });
		if (t.view === "activity") return navigate({ to: "/r/$owner/$name/activity", params: t.repo, search: t.search ?? {} });
		return navigate({ to: `/r/$owner/$name/${t.view}`, params: t.repo });
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<SidebarMenuButton size="lg" tooltip={label} aria-label={`Repository: ${label}`}>
					<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
						<Factory className="size-4" />
					</div>
					<div className="grid flex-1 text-left leading-tight">
						<span className="truncate font-semibold">Feanor</span>
						<span className="truncate text-xs text-muted-foreground">{label}</span>
					</div>
					<ChevronsUpDown className="ml-auto size-4" />
				</SidebarMenuButton>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="min-w-64">
				<DropdownMenuLabel>Repositories</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={value} onValueChange={(v) => void switchTo(v)}>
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
					<Link to="/add">
						<Plus className="size-4" /> Add a project
					</Link>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
