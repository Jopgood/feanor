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
	const m = /^(.+?) \(in (Linear|console)\): ([\s\S]*)$/.exec(text) ?? /^@(\S+?): ([\s\S]*)$/.exec(text);
	if (!m) return { name: "Requester", text };
	return m.length === 4 ? { name: m[1], text: m[3] } : { name: m[1], text: m[2] };
}
