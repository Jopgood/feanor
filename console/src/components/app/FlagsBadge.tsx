import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { SidebarMenuBadge } from "@/components/ui/sidebar";
import { openFlagsQuery } from "@/data/open-flags";
import { repoParams } from "@/lib/routes";

/**
 * The health badge on a sidebar's Activity entry (specs/observability.md, behavior 10): how many
 * watchdog flags are open in one repository, or all of them (`null`), linking to them. None, no badge.
 */
export function FlagsBadge({ repo }: { repo: string | null }) {
	const { data: open = 0 } = useQuery(openFlagsQuery(repo));
	if (open === 0) return null;
	const label = `${open} open watchdog ${open === 1 ? "flag" : "flags"}`;
	const link = {
		search: { flag: "open" },
		"aria-label": label,
		title: label,
		className: "flex h-full min-w-5 items-center justify-center rounded-md px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring",
	};
	const count = open > 99 ? "99+" : open;
	return (
		<SidebarMenuBadge className="pointer-events-auto bg-status-red-wash px-0 text-status-red-foreground peer-hover/menu-button:text-status-red-foreground peer-data-active/menu-button:text-status-red-foreground">
			{repo === null ? (
				<Link to="/all/activity" {...link}>
					{count}
				</Link>
			) : (
				<Link to="/r/$owner/$name/activity" params={repoParams(repo)} {...link}>
					{count}
				</Link>
			)}
		</SidebarMenuBadge>
	);
}
