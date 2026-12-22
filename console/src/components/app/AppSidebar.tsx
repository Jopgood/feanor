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
import { Link } from "@tanstack/react-router";
import type { Where } from "@/hooks/use-where";
import { repoParams } from "@/lib/routes";
import { FlagsBadge } from "./FlagsBadge";
import { NAV } from "./nav";
import { RepoSwitcher } from "./RepoSwitcher";
import { UserMenu } from "./UserMenu";

/** The sidebar: the repository switcher, the pages across repositories, one repository's views, and the user. */
export function AppSidebar({
	where,
	label,
	repo,
	repos,
	waiting,
	user,
}: {
	/** The matched route's scope and view. */
	where: Where;
	/** Where you are, as the switcher names it. */
	label: string;
	/** The repository shown, when it is visible. */
	repo: string | null;
	repos: string[] | null;
	/** Tasks waiting on someone, as the Tasks entry's badge. */
	waiting: number;
	user: string | null | undefined;
}) {
	const all = where.scope === "all";
	return (
		<Sidebar collapsible="icon">
			<SidebarHeader>
				<SidebarMenu>
					<SidebarMenuItem>
						<RepoSwitcher where={where} label={label} value={all ? "all" : (repo ?? "")} repos={repos} />
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarHeader>
			<SidebarContent>
				<SidebarGroup>
					<SidebarGroupContent>
						<SidebarMenu>
							<SidebarMenuItem>
								<SidebarMenuButton asChild isActive={all && where.view === "tasks"} tooltip="All repositories">
									<Link to="/all">
										<LayoutList />
										<span>All repositories</span>
									</Link>
								</SidebarMenuButton>
							</SidebarMenuItem>
							<SidebarMenuItem>
								<SidebarMenuButton asChild isActive={all && where.view === "activity"} tooltip="All activity">
									<Link to="/all/activity" search={{}}>
										<ActivityIcon />
										<span>All activity</span>
									</Link>
								</SidebarMenuButton>
								{all && <FlagsBadge repo={null} />}
							</SidebarMenuItem>
							<SidebarMenuItem>
								<SidebarMenuButton asChild isActive={where.scope === "add"} tooltip="Add a project">
									<Link to="/add">
										<FolderPlus />
										<span>Add a project</span>
									</Link>
								</SidebarMenuButton>
							</SidebarMenuItem>
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>
				{repo && (
					<SidebarGroup>
						<SidebarGroupLabel className="font-mono tracking-wider uppercase">{repo.split("/")[1]}</SidebarGroupLabel>
						<SidebarGroupContent>
							<SidebarMenu>
								{NAV.map(({ id, label, icon: Icon }) => (
									<SidebarMenuItem key={id}>
										<SidebarMenuButton asChild isActive={where.view === id} tooltip={label}>
											<Link to={`/r/$owner/$name/${id}`} params={repoParams(repo)}>
												<Icon />
												<span>{label}</span>
											</Link>
										</SidebarMenuButton>
										{id === "tasks" && waiting > 0 && <SidebarMenuBadge aria-label={`${waiting} waiting`}>{waiting}</SidebarMenuBadge>}
										{id === "activity" && <FlagsBadge repo={repo} />}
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
