// Rows for an insert from `json_each(?)`: D1 allows 100 parameters per query, so many rows go in as JSON.

const ROWS_PER_INSERT = 500;
/** The longest JSON for one insert, in characters: at three bytes each, still under D1's 2 MB for a value. */
const JSON_PER_INSERT = 600_000;

/** The rows as JSON arrays small enough for one insert each. */
export function jsonChunks(rows: readonly object[]): string[] {
	const out: string[] = [];
	let part: string[] = [];
	let size = 0;
	for (const r of rows) {
		const json = JSON.stringify(r);
		if (part.length && (part.length === ROWS_PER_INSERT || size + json.length > JSON_PER_INSERT)) {
			out.push(`[${part.join()}]`);
			part = [];
			size = 0;
		}
		part.push(json);
		size += json.length + 1;
	}
	if (part.length) out.push(`[${part.join()}]`);
	return out;
}
