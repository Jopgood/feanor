// The console's preferences (specs/console-state.md, behaviors 17–25): one zustand store with
// `persist` over localStorage, under `feanor:preferences` at version 1. It holds each table's column
// order and visibility, filter panel and recent searches, the Live or Refresh every choice, and the
// secret marks. Server data never goes here (TanStack Query has it), and filters never do (they are
// in the address, through nuqs). This is the only file that touches localStorage.
//
// The store reads storage synchronously when it is created, so the first render already shows the
// stored values. `merge` checks each stored field on its own, and on the first load without the key
// the old keys are imported and deleted. The logic is plain functions over an injected `Storage`, so
// `preferences.test.ts` runs it without a browser.
import { z } from "zod";
import { useStore } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";
import { createStore } from "zustand/vanilla";
import { Preferences, RefreshChoice, SecretDone, StoredPreferences, TableFields, type TableField, type TablePreferences } from "@/lib/schemas/preferences";

export const PREFERENCES_KEY = "feanor:preferences";
export const PREFERENCES_VERSION = 1;

export const DEFAULTS: Preferences = { tables: {}, refresh: "off", secretDone: {} };

/** Writes go through these; each checks its value before storing it. */
export type PreferenceActions = {
	/** Stores one field of one table. A value that doesn't fit the field's schema is dropped, with a warning. */
	setTableField: (table: string, field: TableField, value: unknown) => void;
	setRefresh: (choice: RefreshChoice) => void;
	/** Marks or unmarks the Claude secret as done for `owner/name`, in any case. */
	setSecretMark: (repo: string, on: boolean) => void;
};
export type PreferencesState = Preferences & PreferenceActions;

export type Warn = (message: string) => void;
const consoleWarn: Warn = (message) => console.warn(message);

const Unknowns = z.record(z.string(), z.unknown());
const TABLE_FIELDS = Object.keys(TableFields) as TableField[]; // the keys of a literal object

/** The stored Live or Refresh every choice, or Off when nothing (or something unknown) is stored. */
export function readChoice(stored: unknown): RefreshChoice {
	const r = RefreshChoice.safeParse(stored);
	return r.success ? r.data : "off";
}

/** Whether the Claude secret is marked done for `repo`, in any case. */
export function secretMarked(state: Preferences, repo: string): boolean {
	return state.secretDone[repo.toLowerCase()] === true;
}

// The keys the data-table blocks pass to `useLocalStorage` (lib/constants/local-storage.ts).
const SLOT = /^data-table-(visibility|column-order|command|controls)-(.+)$/;
const SLOT_FIELD = { visibility: "visibility", "column-order": "order", command: "searches", controls: "controls" } as const;

/** The table and field a `useLocalStorage` key stands for, or null for a key the store doesn't know. */
export function preferenceSlot(key: string): { table: string; field: TableField } | null {
	const m = SLOT.exec(key);
	if (!m) return null;
	const kind = m[1] as keyof typeof SLOT_FIELD; // the regex only matches these four
	return { table: m[2], field: SLOT_FIELD[kind] };
}

/**
 * The stored state, each field checked on its own (behavior 19): a field that fails goes back to its
 * default and is named in `bad`, and the rest keep their stored values. Nothing stored gives the
 * defaults. A table's fields are checked one by one too, so one bad column order keeps the rest.
 */
export function readPreferences(persisted: unknown): { value: Preferences; bad: string[] } {
	if (persisted === undefined || persisted === null) return { value: DEFAULTS, bad: [] };
	const stored = Unknowns.safeParse(persisted);
	if (!stored.success) return { value: DEFAULTS, bad: ["preferences"] };
	const bad: string[] = [];
	const s = stored.data;

	let refresh = DEFAULTS.refresh;
	if (s.refresh !== undefined) {
		const r = RefreshChoice.safeParse(s.refresh);
		if (r.success) refresh = r.data;
		else bad.push("refresh");
	}

	let secretDone = DEFAULTS.secretDone;
	if (s.secretDone !== undefined) {
		const r = SecretDone.safeParse(s.secretDone);
		if (r.success) secretDone = r.data;
		else bad.push("secretDone");
	}

	const tables: Record<string, TablePreferences> = {};
	if (s.tables !== undefined) {
		const all = Unknowns.safeParse(s.tables);
		if (!all.success) bad.push("tables");
		else
			for (const [id, raw] of Object.entries(all.data)) {
				const fields = Unknowns.safeParse(raw);
				if (!fields.success) {
					bad.push(`tables.${id}`);
					continue;
				}
				let table: TablePreferences = {};
				for (const field of TABLE_FIELDS) {
					const value = fields.data[field];
					if (value === undefined) continue;
					const r = TableFields[field].safeParse(value);
					if (r.success) table = { ...table, [field]: r.data };
					else bad.push(`tables.${id}.${field}`);
				}
				tables[id] = table;
			}
	}

	return { value: { tables, refresh, secretDone }, bad };
}

/** `persist`'s `merge`: the checked stored state over the defaults, with one warning naming the fields that failed. */
export function mergePreferences(persisted: unknown, current: PreferencesState, warn: Warn = consoleWarn): PreferencesState {
	const { value, bad } = readPreferences(persisted);
	if (bad.length) warn(`Preferences: ${bad.join(", ")} didn't parse and went back to the default.`);
	return { ...current, ...value };
}

/** `persist`'s `migrate`, called with the stored version when it isn't this one. Version 1 has nothing to migrate. */
export function migratePreferences(persisted: unknown, _version: number): unknown {
	return persisted;
}

// The keys before this store (behavior 21). Both Activity views' tables were `activity-<repo or all>`;
// they share `activity` now (behavior 22).
const OLD_TABLE = /^data-table-(visibility|column-order|command)-(.+)$/;
const OLD_CONTROLS = "data-table-controls";
const OLD_REFRESH = "feanor.activity.refresh";
const OLD_SECRET = "feanor:secret-done:";
const tableId = (id: string) => (id.startsWith("activity-") ? "activity" : id);

function isOldKey(key: string): boolean {
	return OLD_TABLE.test(key) || key === OLD_CONTROLS || key === OLD_REFRESH || key.startsWith(OLD_SECRET);
}

function parseJson(raw: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		return undefined;
	}
}

/**
 * The one-time import (behavior 21): reads the old keys from `storage`, keeps what parses, writes the
 * new key and deletes the old ones. The all-repositories Activity table wins over a repository's when
 * both had a layout.
 */
export function importOldKeys(storage: Storage): Preferences {
	const old: string[] = [];
	for (let i = 0; i < storage.length; i++) {
		const key = storage.key(i);
		if (key !== null && isOldKey(key)) old.push(key);
	}
	old.sort((a, b) => Number(a.endsWith("-activity-all")) - Number(b.endsWith("-activity-all")));

	const tables: Record<string, TablePreferences> = {};
	const prefs: Preferences = { tables, refresh: DEFAULTS.refresh, secretDone: {} };
	const setField = (id: string, field: TableField, raw: unknown) => {
		const r = TableFields[field].safeParse(raw);
		if (r.success) tables[id] = { ...tables[id], [field]: r.data };
	};
	for (const key of old) {
		const raw = storage.getItem(key);
		if (raw === null) continue;
		const m = OLD_TABLE.exec(key);
		if (m) setField(tableId(m[2]), SLOT_FIELD[m[1] as "visibility" | "column-order" | "command"], parseJson(raw)); // the regex only matches these three
		else if (key === OLD_CONTROLS) setField("activity", "controls", parseJson(raw));
		else if (key === OLD_REFRESH) prefs.refresh = readChoice(raw);
		else if (raw === "1") prefs.secretDone[key.slice(OLD_SECRET.length).toLowerCase()] = true;
	}

	const value: StorageValue<Preferences> = { state: prefs, version: PREFERENCES_VERSION };
	storage.setItem(PREFERENCES_KEY, JSON.stringify(value));
	for (const key of old) storage.removeItem(key);
	return prefs;
}

/**
 * `persist`'s storage over `storage`, read synchronously. A missing key runs the import; JSON that
 * doesn't parse gives the defaults. A `storage` that throws (private mode, quota) or is missing keeps
 * the preferences in memory for the session, with nothing shown (behavior 24).
 */
export function preferencesStorage(storage: Storage | null, warn: Warn = consoleWarn): PersistStorage<unknown> {
	return {
		getItem(name) {
			if (!storage) return null;
			try {
				const raw = storage.getItem(name);
				if (raw === null) return name === PREFERENCES_KEY ? { state: importOldKeys(storage), version: PREFERENCES_VERSION } : null;
				const stored = StoredPreferences.safeParse(parseJson(raw));
				if (stored.success) return stored.data;
				warn("Preferences: the stored value didn't parse; using the defaults.");
				return null;
			} catch {
				return null;
			}
		},
		setItem(name, value) {
			try {
				storage?.setItem(name, JSON.stringify(value));
			} catch {}
		},
		removeItem(name) {
			try {
				storage?.removeItem(name);
			} catch {}
		},
	};
}

export type PreferencesOptions = { warn?: Warn; migrate?: (persisted: unknown, version: number) => unknown };

/** A preferences store over `storage`. The console uses the one below, over localStorage. */
export function createPreferencesStore(storage: Storage | null, options: PreferencesOptions = {}) {
	const warn = options.warn ?? consoleWarn;
	return createStore<PreferencesState>()(
		persist<PreferencesState, [], [], unknown>(
			(set) => ({
				...DEFAULTS,
				setTableField: (table, field, value) => {
					const r = TableFields[field].safeParse(value);
					if (!r.success) {
						warn(`Preferences: dropped a ${field} for ${table} that didn't parse.`);
						return;
					}
					set((s) => ({ tables: { ...s.tables, [table]: { ...s.tables[table], [field]: r.data } } }));
				},
				setRefresh: (refresh) => set({ refresh }),
				setSecretMark: (repo, on) =>
					set((s) => {
						const secretDone = { ...s.secretDone };
						if (on) secretDone[repo.toLowerCase()] = true;
						else delete secretDone[repo.toLowerCase()];
						return { secretDone };
					}),
			}),
			{
				name: PREFERENCES_KEY,
				version: PREFERENCES_VERSION,
				storage: preferencesStorage(storage, warn),
				partialize: ({ tables, refresh, secretDone }): Preferences => ({ tables, refresh, secretDone }),
				migrate: options.migrate ?? migratePreferences,
				merge: (persisted, current) => mergePreferences(persisted, current, warn),
			},
		),
	);
}
export type PreferencesStore = ReturnType<typeof createPreferencesStore>;

/**
 * Tab sync (behavior 23): a `storage` event for the key, or a cleared storage, rereads it, so a change
 * in one tab shows in the others and a stale tab doesn't write over it. Returns the unsubscribe.
 */
export function syncTabs(store: PreferencesStore, target: EventTarget): () => void {
	const onStorage = (e: Event) => {
		const key: unknown = Reflect.get(e, "key");
		if (key === PREFERENCES_KEY || key === null) void store.persist.rehydrate();
	};
	target.addEventListener("storage", onStorage);
	return () => target.removeEventListener("storage", onStorage);
}

function browserStorage(): Storage | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}

/** The console's preferences. */
export const preferences = createPreferencesStore(browserStorage());
if (typeof window !== "undefined") syncTabs(preferences, window);

/** Reads the preferences in a component, re-rendering when the selected value changes. */
export function usePreferences<U>(selector: (state: PreferencesState) => U): U {
	return useStore(preferences, selector);
}
