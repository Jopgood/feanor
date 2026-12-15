import { StatusBadge as ToneBadge, type Tone } from "@feanor/status-badge";
import type { RunRow } from "@/data/runs";
import type { Status } from "@/data/tasks";

export const STATUS: Record<Status, { label: string; tone: Tone }> = {
	waiting: { label: "Waiting", tone: "amber" },
	running: { label: "Running", tone: "blue" },
	failed: { label: "Failed", tone: "red" },
	done: { label: "Done", tone: "green" },
};

export function StatusBadge({ status }: { status: Status }) {
	return <ToneBadge tone={STATUS[status].tone}>{STATUS[status].label}</ToneBadge>;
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
	return <ToneBadge tone={RUN[status].tone}>{RUN[status].label}</ToneBadge>;
}
