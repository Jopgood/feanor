// The activity view's filters as a query part (`level=error&at=1765700000000-1765786400000`): the
// request to `GET /api/activity` (use-activity-table.tsx) is built with `formatQuery`, and the
// table compares filters with `sameFilter`. The address itself is written by nuqs
// (lib/store/adapters/nuqs), in the same format.
//
// Pure functions over the blocks' types, so `node --test` runs them as they are.
import type { FieldBuilder, SchemaDefinition } from "./store/schema/types";

type State = Record<string, unknown>;

/** Percent-encodes a value, but keeps the characters filters use (`,` `:` `/` `@`) readable. */
const encode = (s: string) => encodeURIComponent(s).replace(/%(2C|3A|2F|40)/gi, (m) => decodeURIComponent(m));

const config = (field: FieldBuilder<unknown>) => field._config;

/** Whether a value is unset: null, undefined or an empty list. */
const unset = (value: unknown) => value === null || value === undefined || (Array.isArray(value) && value.length === 0);

/** The schema's fields set in a query part (`level=error&at=1-2`). Unknown keys, and values that don't parse, are left out. */
export function parseQuery(schema: SchemaDefinition, query: string): State {
	const params = new URLSearchParams(query.replace(/^\?/, ""));
	const out: State = {};
	for (const [key, field] of Object.entries(schema)) {
		const raw = params.get(key);
		if (raw === null || raw === "") continue;
		const value = config(field).parse(raw);
		if (!unset(value)) out[key] = value;
	}
	return out;
}

export interface FormatOptions {
	/** Only these keys; every field of the schema when left out. */
	only?: readonly string[];
	/** Keep a value equal to its field's default. The address leaves defaults out; a request keeps them. */
	defaults?: boolean;
}

/** The query part for a state, without `?`: the set fields, in the schema's order. */
export function formatQuery(schema: SchemaDefinition, state: State, options: FormatOptions = {}): string {
	const parts: string[] = [];
	for (const [key, field] of Object.entries(schema)) {
		if (options.only && !options.only.includes(key)) continue;
		const value = state[key];
		if (unset(value)) continue;
		const { serialize, defaultValue } = config(field);
		const text = serialize(value);
		if (text === "") continue;
		if (!options.defaults && !unset(defaultValue) && text === serialize(defaultValue)) continue;
		parts.push(`${key}=${encode(text)}`);
	}
	return parts.join("&");
}

/** The schema's defaults, by key. */
export function schemaDefaults(schema: SchemaDefinition): State {
	return Object.fromEntries(Object.entries(schema).map(([key, field]) => [key, config(field).defaultValue]));
}

/** The same filter value: unset (null, undefined, []) equals unset, Dates by time, lists item by item. */
export function sameFilter(a: unknown, b: unknown): boolean {
	if (unset(a) || unset(b)) return unset(a) && unset(b);
	if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((x, i) => sameFilter(x, b[i]));
	}
	return a === b;
}

/** The page cursor's keys: the request sends them (`formatQuery`), the address never holds them. */
export const PAGE_KEYS = ["cursor", "direction"] as const;

/** The fields kept in the address: the schema without the page cursor. */
export function addressFields(schema: SchemaDefinition): SchemaDefinition {
	return Object.fromEntries(Object.entries(schema).filter(([key]) => !(PAGE_KEYS as readonly string[]).includes(key)));
}
