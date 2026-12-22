import type { RunRow } from "@/data/runs";
import type { Status } from "@/data/tasks";

// Chart colours come from the status tokens in index.css, so charts and badges agree.
export const RUN_STATUS_COLOR: Record<RunRow["status"], string> = {
	queued: "var(--status-amber)",
	running: "var(--status-blue)",
	success: "var(--status-green)",
	failed: "var(--status-red)",
	cancelled: "var(--status-grey-foreground)",
	skipped: "var(--status-grey-foreground)",
};

export const RUN_STATUS_LABEL: Record<RunRow["status"], string> = {
	queued: "Queued",
	running: "Running",
	success: "Success",
	failed: "Failed",
	cancelled: "Cancelled",
	skipped: "Skipped",
};

export const TASK_STATUS_COLOR: Record<Status, string> = {
	waiting: "var(--status-amber)",
	running: "var(--status-blue)",
	failed: "var(--status-red)",
	done: "var(--status-green)",
};
