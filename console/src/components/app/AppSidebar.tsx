import { Activity as ActivityIcon, FolderPlus, LayoutList } from "lucide-react";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuBadge,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarRail,
} from "@/components/ui/sidebar";
import { ADD, ALL, formatHash, type AllView, type Page, type Route, type View } from "@/lib/route";
import { NAV } from "./nav";
import { RepoSwitcher } from "./RepoSwitcher";
import { UserMenu } from "./UserMenu";

/** The sidebar: the repository switcher, the pages across repositories, one repository's views, and the user. */
export function AppSidebar({
	route,
	page,
	repo,
	repos,
	view,
	allView,
	where,
	waiting,
	user,
}: {
	route: Route;
	page: Page;
	repo: string | null;
	repos: string[] | null;
	view: View | null;
	allView: AllView | null;
	where: string;
	/** Tasks waiting on someone, as the Tasks entry's badge. */
	waiting: number;
	user: string | null | undefined;
}) {
	return (
		<Sidebar collapsible="icon">
			<SidebarHeader>
				<SidebarMenu>
					<SidebarMenuItem>
						<RepoSwitcher route={route} where={where} value={page === "all" ? "all" : (repo ?? "")} repos={repos} />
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
						<UserMenu user={user} />
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarFooter>
			<SidebarRail />
		</Sidebar>
	);
}
