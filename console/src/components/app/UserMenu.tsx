import { ChevronsUpDown, LogOut } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { SIGN_OUT } from "@/lib/session";

/** The sidebar's footer: who is signed in, and Sign out. */
export function UserMenu({ user }: { user: string | null | undefined }) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<SidebarMenuButton size="lg" tooltip={user ?? "Not signed in"}>
					<div className="flex size-8 items-center justify-center rounded-full bg-sidebar-accent text-xs font-medium">
						{(user ?? "?")[0]?.toUpperCase()}
					</div>
					<div className="grid flex-1 text-left leading-tight">
						<span className="truncate text-sm font-medium">{user ?? "Not signed in"}</span>
						<span className="truncate text-xs text-muted-foreground">{user ? "Signed in with GitHub" : "Sign in to act"}</span>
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
	);
}
