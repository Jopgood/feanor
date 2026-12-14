// The Activity view's time ranges: the presets in the time filter, and what the empty state says
// about the range in use and how it offers to widen it.
import type { DatePreset } from "@/components/data-table/types";

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

/** The time range's presets, from now: the last 15 minutes, hour, 24 hours and 7 days. */
export function timePresets(now: number): DatePreset[] {
	return [
		{ label: "Last 15 minutes", from: new Date(now - 15 * MIN), to: new Date(now), shortcut: "q" },
		{ label: "Last hour", from: new Date(now - HOUR), to: new Date(now), shortcut: "h" },
		{ label: "Last 24 hours", from: new Date(now - DAY), to: new Date(now), shortcut: "d" },
		{ label: "Last 7 days", from: new Date(now - 7 * DAY), to: new Date(now), shortcut: "w" },
	];
}

const PRESET_NAMES = [
	{ ms: 15 * MIN, name: "15 minutes" },
	{ ms: HOUR, name: "hour" },
	{ ms: DAY, name: "24 hours" },
	{ ms: 7 * DAY, name: "7 days" },
];

/** What the empty state says about the time range `at`, and the wider range it offers. */
export interface EmptyRange {
	title: string;
	/** Whether a time range is set at all. */
	ranged: boolean;
	/** The last 7 days, offered when the range is shorter than that. */
	wider: { label: string; at: [Date, Date] } | null;
}

export function emptyRange(at: readonly (Date | null)[], now: number): EmptyRange {
	const [from, to] = at.length === 2 && at[0] && at[1] ? [at[0], at[1]] : [];
	if (!from || !to) return { title: "No activity matches these filters", ranged: false, wider: null };
	const span = to.getTime() - from.getTime();
	const recent = Math.abs(now - to.getTime()) < 2 * MIN;
	const named = recent ? PRESET_NAMES.find((p) => Math.abs(p.ms - span) < MIN)?.name : undefined;
	return {
		title: named ? `No activity in the last ${named}` : "No activity in this time range",
		ranged: true,
		wider: span < 7 * DAY ? { label: "Last 7 days", at: [new Date(now - 7 * DAY), new Date(now)] } : null,
	};
}
