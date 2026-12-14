// The activity view's one control for following new rows (specs/observability.md, behavior 8):
// Live, which polls every 5 seconds and adds rows at the top, or Refresh every, which reloads the
// view from the top on an interval, or Off. Only one is on at a time, and the choice is kept in
// localStorage for the next visit. Pure, so it is tested without a browser.

export const REFRESH_KEY = "feanor.activity.refresh";

/** Live's poll, the data-table-live default. */
export const LIVE_MS = 5_000;

export const REFRESH_EVERY = [
	{ value: "10s", label: "10 seconds", ms: 10_000 },
	{ value: "30s", label: "30 seconds", ms: 30_000 },
	{ value: "1m", label: "1 minute", ms: 60_000 },
	{ value: "5m", label: "5 minutes", ms: 300_000 },
] as const;

export type RefreshEvery = (typeof REFRESH_EVERY)[number]["value"];
export type RefreshChoice = "live" | "off" | RefreshEvery;

/** The stored choice, or Off when nothing (or something unknown) is stored. */
export function readChoice(stored: string | null): RefreshChoice {
	if (stored === "live" || stored === "off") return stored;
	return REFRESH_EVERY.find((r) => r.value === stored)?.value ?? "off";
}

/** How often Refresh every reloads the view, or null when it is off (Live or Off). */
export function refreshMs(choice: RefreshChoice): number | null {
	return REFRESH_EVERY.find((r) => r.value === choice)?.ms ?? null;
}

/** What the control's button says. */
export function choiceLabel(choice: RefreshChoice): string {
	if (choice === "live") return "Live";
	const every = REFRESH_EVERY.find((r) => r.value === choice);
	return every ? `Every ${every.value}` : "Refresh off";
}
