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
import { go } from "@/hooks/use-route";
import { ADD, formatHash, switchTo, type Route } from "@/lib/route";

/** The sidebar's header: where you are, and a menu to switch repository or add a project. */
export function RepoSwitcher({
	route,
	where,
	value,
	repos,
}: {
	route: Route;
	where: string;
	/** The radio item that is on: `all`, or the repository. */
	value: string;
	repos: string[] | null;
}) {
	return (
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
				<DropdownMenuRadioGroup value={value} onValueChange={(v) => go(switchTo(route, v))}>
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
	);
}
