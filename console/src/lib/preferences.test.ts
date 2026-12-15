import assert from "node:assert/strict";
import { test } from "node:test";
import { REFRESH_EVERY } from "./activity-refresh.ts";
import {
	createPreferencesStore,
	DEFAULTS,
	PREFERENCES_KEY,
	PREFERENCES_VERSION,
	preferenceSlot,
	readChoice,
	secretMarked,
	syncTabs,
	type Warn,
} from "./preferences.ts";
import { RefreshChoice } from "./schemas/preferences.ts";

/** A `Storage` in memory, as localStorage behaves. */
class FakeStorage implements Storage {
	private items = new Map<string, string>();
	constructor(items: Record<string, string> = {}) {
		for (const [k, v] of Object.entries(items)) this.items.set(k, v);
	}
	get length() {
		return this.items.size;
	}
	key(i: number) {
		return [...this.items.keys()][i] ?? null;
	}
	getItem(k: string) {
		return this.items.get(k) ?? null;
	}
	setItem(k: string, v: string) {
		this.items.set(k, String(v));
	}
	removeItem(k: string) {
		this.items.delete(k);
	}
	clear() {
		this.items.clear();
	}
	keys() {
		return [...this.items.keys()].sort();
	}
}

const stored = (state: unknown, version = PREFERENCES_VERSION) => JSON.stringify({ state, version });
const warnings = () => {
	const seen: string[] = [];
	const warn: Warn = (m) => seen.push(m);
	return { seen, warn };
};
const prefs = (s: ReturnType<typeof createPreferencesStore>) => {
	const { tables, refresh, secretDone } = s.getState();
	return { tables, refresh, secretDone };
};

test("with no key and nothing old, the store starts with the defaults", () => {
	const storage = new FakeStorage();
	const { seen, warn } = warnings();
	const store = createPreferencesStore(storage, { warn });
	assert.deepEqual(prefs(store), DEFAULTS);
	assert.deepEqual(seen, []);
});

test("a stored value is there as soon as the store is created, with no wait", () => {
	const storage = new FakeStorage({
		[PREFERENCES_KEY]: stored({ tables: { activity: { order: ["at", "level"], controls: false } }, refresh: "30s", secretDone: { "o/n": true } }),
	});
	const store = createPreferencesStore(storage);
	assert.equal(store.persist.hasHydrated(), true);
	assert.deepEqual(prefs(store), { tables: { activity: { order: ["at", "level"], controls: false } }, refresh: "30s", secretDone: { "o/n": true } });
});

test("a bad field goes back to its default alone, with one warning naming it", () => {
	const storage = new FakeStorage({
		[PREFERENCES_KEY]: stored({ tables: { activity: { order: "at", visibility: { at: false } } }, refresh: "2m", secretDone: { "o/n": true } }),
	});
	const { seen, warn } = warnings();
	const store = createPreferencesStore(storage, { warn });
	assert.deepEqual(prefs(store), { tables: { activity: { visibility: { at: false } } }, refresh: "off", secretDone: { "o/n": true } });
	assert.equal(seen.length, 1);
	assert.match(seen[0], /refresh/);
	assert.match(seen[0], /tables\.activity\.order/);
});

test("stored JSON that doesn't parse gives the defaults", () => {
	const storage = new FakeStorage({ [PREFERENCES_KEY]: "{not json", "feanor.activity.refresh": "1m" });
	const { warn } = warnings();
	const store = createPreferencesStore(storage, { warn });
	assert.deepEqual(prefs(store), DEFAULTS);
	assert.equal(storage.getItem("feanor.activity.refresh"), "1m", "the import runs only when the key is missing");
});

test("the first load imports each old key, keeps what parses, and deletes them", () => {
	const storage = new FakeStorage({
		"data-table-column-order-activity-o/n": JSON.stringify(["level", "at"]),
		"data-table-column-order-activity-all": JSON.stringify(["at", "level"]),
		"data-table-visibility-activity-all": JSON.stringify({ repo: false }),
		"data-table-command-activity-o/n": JSON.stringify([{ search: "level:error", timestamp: 1 }]),
		"data-table-command-infinite": "{broken",
		"data-table-controls": "false",
		"feanor.activity.refresh": "1m",
		"feanor:secret-done:Owner/Name": "1",
		"feanor:secret-done:o/x": "0",
		unrelated: "kept",
	});
	const store = createPreferencesStore(storage);
	const expected = {
		tables: {
			activity: { order: ["at", "level"], visibility: { repo: false }, searches: [{ search: "level:error", timestamp: 1 }], controls: false },
		},
		refresh: "1m",
		secretDone: { "owner/name": true },
	};
	assert.deepEqual(prefs(store), expected);
	assert.deepEqual(storage.keys(), [PREFERENCES_KEY, "unrelated"]);
	assert.deepEqual(JSON.parse(storage.getItem(PREFERENCES_KEY) ?? ""), { state: expected, version: PREFERENCES_VERSION });
});

test("no import when the new key exists: the old keys are neither read nor deleted", () => {
	const storage = new FakeStorage({
		[PREFERENCES_KEY]: stored({ tables: {}, refresh: "off", secretDone: {} }),
		"feanor.activity.refresh": "live",
		"data-table-controls": "false",
	});
	const store = createPreferencesStore(storage);
	assert.equal(store.getState().refresh, "off");
	assert.deepEqual(store.getState().tables, {});
	assert.equal(storage.getItem("feanor.activity.refresh"), "live");
	assert.equal(storage.getItem("data-table-controls"), "false");
});

test("migrate is called with the stored version, and its result is merged and written back", () => {
	const storage = new FakeStorage({ [PREFERENCES_KEY]: stored({ refreshChoice: "5m" }, 0) });
	const calls: [unknown, number][] = [];
	const store = createPreferencesStore(storage, {
		migrate: (persisted, version) => {
			calls.push([persisted, version]);
			return { refresh: "5m" };
		},
	});
	assert.deepEqual(calls, [[{ refreshChoice: "5m" }, 0]]);
	assert.equal(store.getState().refresh, "5m");
	assert.equal(JSON.parse(storage.getItem(PREFERENCES_KEY) ?? "").version, PREFERENCES_VERSION);
});

test("migrate isn't called when the stored version is this one", () => {
	const storage = new FakeStorage({ [PREFERENCES_KEY]: stored({ refresh: "5m" }) });
	let called = false;
	createPreferencesStore(storage, {
		migrate: (p) => {
			called = true;
			return p;
		},
	});
	assert.equal(called, false);
});

test("secret marks are case-insensitive", () => {
	const storage = new FakeStorage();
	const store = createPreferencesStore(storage);
	store.getState().setSecretMark("Owner/Name", true);
	assert.equal(secretMarked(store.getState(), "owner/name"), true);
	assert.equal(secretMarked(store.getState(), "OWNER/NAME"), true);
	assert.equal(secretMarked(store.getState(), "owner/other"), false);
	store.getState().setSecretMark("OWNER/name", false);
	assert.equal(secretMarked(store.getState(), "Owner/Name"), false);
	assert.deepEqual(JSON.parse(storage.getItem(PREFERENCES_KEY) ?? "").state.secretDone, {});
});

test("writes are stored, and a value that doesn't fit its field is dropped with a warning", () => {
	const storage = new FakeStorage();
	const { seen, warn } = warnings();
	const store = createPreferencesStore(storage, { warn });
	store.getState().setTableField("activity", "order", ["a", "b"]);
	store.getState().setTableField("activity", "controls", "yes");
	store.getState().setRefresh("live");
	assert.deepEqual(JSON.parse(storage.getItem(PREFERENCES_KEY) ?? "").state, { tables: { activity: { order: ["a", "b"] } }, refresh: "live", secretDone: {} });
	assert.equal(seen.length, 1);
});

test("storage that throws keeps the preferences in memory, with nothing shown", () => {
	const throwing = new FakeStorage();
	throwing.getItem = () => {
		throw new Error("denied");
	};
	throwing.setItem = () => {
		throw new Error("quota");
	};
	const { seen, warn } = warnings();
	const store = createPreferencesStore(throwing, { warn });
	assert.deepEqual(prefs(store), DEFAULTS);
	store.getState().setRefresh("10s");
	assert.equal(store.getState().refresh, "10s");
	assert.deepEqual(createPreferencesStore(null).getState().refresh, "off");
	assert.deepEqual(seen, []);
});

test("a storage event for the key rereads it, so another tab's change shows", () => {
	const storage = new FakeStorage();
	const store = createPreferencesStore(storage);
	const other = createPreferencesStore(storage);
	const target = new EventTarget();
	const stop = syncTabs(store, target);
	other.getState().setRefresh("30s");
	assert.equal(store.getState().refresh, "off");
	target.dispatchEvent(Object.assign(new Event("storage"), { key: "something-else" }));
	assert.equal(store.getState().refresh, "off");
	target.dispatchEvent(Object.assign(new Event("storage"), { key: PREFERENCES_KEY }));
	assert.equal(store.getState().refresh, "30s");
	stop();
});

test("the blocks' keys map to a table and a field, and other keys to nothing", () => {
	assert.deepEqual(preferenceSlot("data-table-column-order-activity"), { table: "activity", field: "order" });
	assert.deepEqual(preferenceSlot("data-table-visibility-activity"), { table: "activity", field: "visibility" });
	assert.deepEqual(preferenceSlot("data-table-command-activity"), { table: "activity", field: "searches" });
	assert.deepEqual(preferenceSlot("data-table-controls-activity"), { table: "activity", field: "controls" });
	assert.equal(preferenceSlot("data-table-controls"), null);
	assert.equal(preferenceSlot("theme"), null);
});

test("the stored choice reads back, anything else is Off, and the schema knows every interval", () => {
	for (const c of ["live", "off", "10s", "30s", "1m", "5m"] as const) assert.equal(readChoice(c), c);
	for (const s of [null, "", "2m", "LIVE"]) assert.equal(readChoice(s), "off", String(s));
	assert.deepEqual(RefreshChoice.options, ["live", "off", ...REFRESH_EVERY.map((r) => r.value)]);
});
