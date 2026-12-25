/** "4m ago", "1h ago", "2d ago". */
export function ago(iso: string | null | undefined, now = Date.now()): string {
	if (!iso) return "-";
	const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
	if (s < 60) return "just now";
	if (s < 3600) return `${Math.floor(s / 60)}m ago`;
	if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
	return `${Math.floor(s / 86400)}d ago`;
}

/** 95 → "1m 35s". */
export function duration(sec: number): string {
	if (sec < 60) return `${sec}s`;
	const m = Math.floor(sec / 60);
	if (m < 60) return `${m}m ${sec % 60}s`;
	return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Splits a thread entry's text into who said it and what. */
export function speaker(from: string, text: string): { name: string; text: string } {
	if (from.startsWith("factory/")) return { name: `Factory · ${from.slice(8)}`, text };
	// "Ann (in Linear): …" from any origin, or "@ann: …" from a GitHub comment.
	const m = /^([^@\n][^\n]*?) \(in [^()\n]{1,40}\): ([\s\S]*)$/.exec(text) ?? /^@(\S+?): ([\s\S]*)$/.exec(text);
	return m ? { name: m[1], text: m[2] } : { name: "Requester", text };
}

/** 950 → "950", 1234 → "1.2k", 2_500_000 → "2.5M". The data-table blocks' facet counts read it. */
export function formatCompactNumber(value: number): string {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
	if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
	return value.toString();
}
