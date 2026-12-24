// How long the relay keeps things: a number of days in a var (wrangler.jsonc).
export const DEFAULT_RETENTION_DAYS = 30;

/** A retention var as whole days: 30 when unset or not a number, and 0 keeps everything. */
export function days(value: string | undefined): number {
	const raw = value?.trim();
	if (!raw) return DEFAULT_RETENTION_DAYS;
	const n = Number(raw);
	return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_RETENTION_DAYS;
}

/** The time before which things have expired, or null when they never do. */
export const expiry = (keepDays: number, now: number): number | null => (keepDays === 0 ? null : now - keepDays * 86_400_000);
