import { ChevronDown, Timer } from "lucide-react";
import { DataTableRefreshButton } from "@/components/data-table/data-table-refresh-button";
import { LiveButton } from "@/components/data-table/data-table-live/live-button";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useRefreshEvery } from "@/hooks/use-refresh-every";
import { choiceLabel, LIVE_MS, REFRESH_EVERY } from "@/lib/activity-refresh";
import { StoreToTable } from "./StoreToTable";

/**
 * Live or Refresh every, as one control: the refresh button, the Live button, and a menu for the
 * choice. Live polls for newer rows every 5 seconds; Refresh every reloads the view from the top.
 */
export function RefreshControl({ refresh, fetchPreviousPage }: { refresh: () => void; fetchPreviousPage: () => Promise<unknown> }) {
	const { live, choice, pick } = useRefreshEvery(refresh);
	return (
		<div className="flex items-center gap-2">
			<StoreToTable />
			<DataTableRefreshButton onClick={refresh} />
			<div className="flex items-center">
				<LiveButton fetchPreviousPage={fetchPreviousPage} columnId="at" />
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="outline" className="ml-1 gap-1 px-2 shadow-none" aria-label="Live or Refresh every">
							<Timer className="size-4" />
							<span className="hidden text-xs sm:inline">{live ? `Every ${LIVE_MS / 1000}s` : choiceLabel(choice)}</span>
							<ChevronDown className="size-3" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="min-w-52">
						<DropdownMenuRadioGroup value={live ? "live" : choice === "live" ? "off" : choice} onValueChange={pick}>
							<DropdownMenuRadioItem value="live">Live, every {LIVE_MS / 1000} seconds</DropdownMenuRadioItem>
							<DropdownMenuSeparator />
							<DropdownMenuLabel className="text-xs text-muted-foreground">Refresh every</DropdownMenuLabel>
							{REFRESH_EVERY.map((r) => (
								<DropdownMenuRadioItem key={r.value} value={r.value}>
									{r.label}
								</DropdownMenuRadioItem>
							))}
							<DropdownMenuRadioItem value="off">Off</DropdownMenuRadioItem>
						</DropdownMenuRadioGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</div>
	);
}
