import { Badge } from "@/components/ui/badge";
import type { RunRow, Status } from "@/lib/api";

type Tone = "amber" | "blue" | "red" | "green" | "grey";

export const STATUS: Record<Status, { label: string; tone: Tone }> = {
	waiting: { label: "Waiting", tone: "amber" },
	running: { label: "Running", tone: "blue" },
	failed: { label: "Failed", tone: "red" },
	done: { label: "Done", tone: "green" },
};

export function StatusBadge({ status }: { status: Status }) {
	return <Badge variant={STATUS[status].tone}>{STATUS[status].label}</Badge>;
}

const RUN: Record<RunRow["status"], { label: string; tone: Tone }> = {
	queued: { label: "Queued", tone: "amber" },
	running: { label: "Running", tone: "blue" },
	success: { label: "Success", tone: "green" },
	failed: { label: "Failed", tone: "red" },
	cancelled: { label: "Cancelled", tone: "grey" },
	skipped: { label: "Skipped", tone: "grey" },
};

export function RunBadge({ status }: { status: RunRow["status"] }) {
	return <Badge variant={RUN[status].tone}>{RUN[status].label}</Badge>;
}
