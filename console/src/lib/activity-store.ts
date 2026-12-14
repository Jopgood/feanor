// The activity view's filters in the address (specs/observability.md, Console). The console routes
// by hash, so the data-table blocks' nuqs adapter, which keeps state in `location.search`, doesn't
// fit. This `StoreAdapter` keeps the filters in the hash's query part instead, after `?`:
// `#/all/activity?level=error&at=1765700000000-1765786400000`. route.ts keeps that part for the
// activity view.
//
// Pure functions, and an adapter over an injected `HashLocation`, so it is tested without a browser.
// It imports the blocks' types only, so `node --test` runs it as it is.
import type { StoreAdapter } from "./store/adapter/types";
import type { FieldBuilder, SchemaDefinition, StoreSnapshot } from "./store/schema/types";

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

/** Where the adapter reads and writes the query part. In the browser, `browserHash()`. */
export interface HashLocation {
	/** The query part in the address now, without `?`. */
	read(): string;
	/** Puts a query part in the address, keeping its path. */
	write(query: string): void;
	/** Calls back when the address changes, by back, forward, a link or `write`. Returns the unsubscribe. */
	listen(onChange: () => void): () => void;
}

export interface HashStoreOptions {
	id: string;
	location: HashLocation;
	/** Keys kept in memory rather than the address, such as `live`. */
	local?: readonly string[];
}

/**
 * A `StoreAdapter` whose state is the address's query part, plus the `local` keys. Setting state
 * writes the address; a change to the address (back, a shared link) sets the state. The address
 * is read while something subscribes, so a remount picks it up again.
 */
export function createHashStore<T extends State>(schema: SchemaDefinition, options: HashStoreOptions): StoreAdapter<T> {
	const local = options.local ?? [];
	const inHash = Object.keys(schema).filter((k) => !local.includes(k));
	// The schema's defaults are the state's shape: one value per field.
	const defaults = schemaDefaults(schema) as T;
	const fromAddress = (query: string): State => {
		const parsed = parseQuery(schema, query);
		return Object.fromEntries(inHash.map((k) => [k, k in parsed ? parsed[k] : defaults[k]]));
	};

	let snapshot: StoreSnapshot<T> = { state: { ...defaults, ...fromAddress(options.location.read()) }, version: 0 };
	let written = formatQuery(schema, snapshot.state, { only: inHash });
	const listeners = new Set<() => void>();
	let unlisten: (() => void) | null = null;
	let paused = false;
	let pending: Partial<T> | null = null;

	const publish = (state: T) => {
		snapshot = { state, version: snapshot.version + 1 };
		for (const l of listeners) l();
	};
	const commit = (state: T) => {
		const query = formatQuery(schema, state, { only: inHash });
		if (query !== written) {
			written = query;
			options.location.write(query);
		}
		publish(state);
	};
	const sync = () => {
		const read = fromAddress(options.location.read());
		const query = formatQuery(schema, read, { only: inHash });
		if (query === written) return; // our own write, or the same filters spelled another way
		written = query;
		publish({ ...snapshot.state, ...read });
	};

	const adapter: StoreAdapter<T> = {
		subscribe(listener) {
			listeners.add(listener);
			if (!unlisten) {
				unlisten = options.location.listen(sync);
				sync(); // the address may have changed while nothing listened
			}
			return () => {
				listeners.delete(listener);
				if (!listeners.size && unlisten) {
					unlisten();
					unlisten = null;
				}
			};
		},
		getSnapshot: () => snapshot,
		getServerSnapshot: () => ({ state: { ...defaults }, version: 0 }),
		setState(partial) {
			if (paused) {
				pending = { ...pending, ...partial };
				return;
			}
			const next: State = { ...snapshot.state };
			// An undefined value clears the field back to its default, as the Live button asks.
			for (const [k, v] of Object.entries(partial)) next[k] = v === undefined ? defaults[k] : v;
			commit(next as T); // the state's keys with new values
		},
		setField(key, value) {
			const partial: Partial<T> = {};
			partial[key] = value;
			adapter.setState(partial);
		},
		reset(fields) {
			const partial: Partial<T> = {};
			for (const k of fields ?? Object.keys(defaults)) partial[k as keyof T] = defaults[k as keyof T]; // the schema's keys are T's
			adapter.setState(partial);
		},
		pause() {
			paused = true;
		},
		resume() {
			paused = false;
			if (pending) {
				const p = pending;
				pending = null;
				adapter.setState(p);
			}
		},
		isPaused: () => paused,
		destroy() {
			listeners.clear();
			unlisten?.();
			unlisten = null;
		},
		getTableId: () => options.id,
		getSchema: () => schema,
		getDefaults: () => defaults,
	};
	return adapter;
}

/** The query part of a hash, without `?`. */
export function hashQuery(hash: string): string {
	const i = hash.indexOf("?");
	return i < 0 ? "" : hash.slice(i + 1);
}

/** A hash with its query part replaced, keeping the path. */
export function withHashQuery(hash: string, query: string): string {
	const i = hash.indexOf("?");
	const path = i < 0 ? hash : hash.slice(0, i);
	return query ? `${path}?${query}` : path;
}

/**
 * The browser's address. A write replaces the history entry, so a dragged slider or a typed
 * filter doesn't fill the back button; a link or a bookmark still opens the same filters.
 */
export function browserHash(): HashLocation {
	return {
		read: () => hashQuery(window.location.hash),
		write: (query) => window.location.replace(withHashQuery(window.location.hash || "#", query)),
		listen(onChange) {
			window.addEventListener("hashchange", onChange);
			return () => window.removeEventListener("hashchange", onChange);
		},
	};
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
