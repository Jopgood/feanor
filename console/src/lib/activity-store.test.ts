import assert from "node:assert/strict";
import { test } from "node:test";
import { createHashStore, formatQuery, hashQuery, parseQuery, sameFilter, withHashQuery } from "./activity-store.ts";
import type { HashLocation } from "./activity-store.ts";
import { field } from "./store/schema/field.ts";

// The filter state's shape, one field per filter type, as generateFilterSchema builds it from
// activity-schema.ts (that file needs Vite, as the schema block renders cells): checkbox lists,
// a number and a text input, the duration slider, the time range, and the view's own fields.
const schema = {
	level: field.array(field.stringLiteral(["error", "warn", "info", "debug"])),
	kind: field.array(field.string()),
	repo: field.array(field.string()),
	issue: field.number(),
	external_ref: field.string(),
	duration_ms: field.array(field.number()).delimiter("-"),
	at: field.array(field.timestamp()).delimiter("-"),
	sort: field.sort(),
	uuid: field.string(),
	live: field.boolean().default(false),
	cursor: field.timestamp(),
	direction: field.stringLiteral(["prev", "next"]),
};

const from = new Date(1_765_700_000_000);
const to = new Date(1_765_786_400_000);

test("every filter type round-trips through the query part", () => {
	const state = {
		level: ["error", "warn"],
		kind: ["run.started", "webhook.received"],
		repo: ["jopgood/feanor-sandbox"],
		issue: 15,
		external_ref: "JOP-121",
		duration_ms: [100, 3000],
		at: [from, to],
		sort: { id: "at", desc: true },
		uuid: "01JF0000000000000000000000",
		live: true,
	};
	const query = formatQuery(schema, state);
	assert.equal(
		query,
		"level=error,warn&kind=run.started,webhook.received&repo=jopgood/feanor-sandbox&issue=15&external_ref=JOP-121" +
			`&duration_ms=100-3000&at=${from.getTime()}-${to.getTime()}&sort=at.desc&uuid=01JF0000000000000000000000&live=true`,
	);
	assert.deepEqual(parseQuery(schema, query), state);
	// A leading `?` reads the same.
	assert.deepEqual(parseQuery(schema, `?${query}`), state);
});

test("parse leaves out unknown keys, empty values and values that don't parse", () => {
	assert.deepEqual(parseQuery(schema, "level=error,loud&issue=x&nope=1&kind=&at=1-2"), { level: ["error"], at: [new Date(1), new Date(2)] });
	assert.deepEqual(parseQuery(schema, "level=loud"), {});
	assert.deepEqual(parseQuery(schema, ""), {});
});

test("format leaves out unset fields and defaults, unless a request asks for them", () => {
	assert.equal(formatQuery(schema, { level: [], issue: null, external_ref: undefined, live: false }), "");
	assert.equal(formatQuery(schema, { live: false, level: ["info"] }, { defaults: true }), "level=info&live=false");
	assert.equal(formatQuery(schema, { level: ["info"], issue: 3 }, { only: ["issue"] }), "issue=3");
	// The page cursor a request adds, as epoch ms.
	assert.equal(formatQuery(schema, { cursor: from, direction: "next" }), `cursor=${from.getTime()}&direction=next`);
	// Anything outside the readable set is encoded.
	assert.equal(formatQuery(schema, { external_ref: "a b&c=d" }), "external_ref=a%20b%26c%3Dd");
	assert.deepEqual(parseQuery(schema, "external_ref=a%20b%26c%3Dd"), { external_ref: "a b&c=d" });
});

test("the hash helpers keep the path and swap the query part", () => {
	assert.equal(hashQuery("#/all/activity?level=error"), "level=error");
	assert.equal(hashQuery("#/all/activity"), "");
	assert.equal(withHashQuery("#/all/activity?level=error", "issue=2"), "#/all/activity?issue=2");
	assert.equal(withHashQuery("#/o/n/activity?level=error", ""), "#/o/n/activity");
});

/** A fake address: `write` and `go` change it; `go` is a link or the back button. */
function fakeLocation(start: string) {
	let query = start;
	const writes: string[] = [];
	const listeners = new Set<() => void>();
	const location: HashLocation = {
		read: () => query,
		write(q) {
			query = q;
			writes.push(q);
			for (const l of listeners) l();
		},
		listen(onChange) {
			listeners.add(onChange);
			return () => listeners.delete(onChange);
		},
	};
	const go = (q: string) => {
		query = q;
		for (const l of listeners) l();
	};
	return { location, writes, go, listeners };
}

test("the adapter reads its state from the address and writes changes back", () => {
	const { location, writes } = fakeLocation("level=error&issue=9");
	const store = createHashStore<Record<string, unknown>>(schema, { id: "activity", location, local: ["live"] });
	assert.deepEqual(store.getSnapshot().state.level, ["error"]);
	assert.equal(store.getSnapshot().state.issue, 9);
	assert.equal(store.getSnapshot().state.live, false);
	assert.equal(store.getTableId(), "activity");

	let calls = 0;
	const off = store.subscribe(() => calls++);
	store.setState({ kind: ["run.finished"] });
	assert.deepEqual(writes, ["level=error&kind=run.finished&issue=9"]);
	// A local key never reaches the address.
	store.setField("live", true);
	assert.equal(writes.length, 1);
	assert.equal(store.getSnapshot().state.live, true);
	// Undefined clears a field, as the Live button does.
	store.setState({ issue: undefined });
	assert.equal(writes.at(-1), "level=error&kind=run.finished");
	store.reset(["level"]);
	assert.equal(writes.at(-1), "kind=run.finished");
	store.reset();
	assert.equal(writes.at(-1), "");
	assert.equal(store.getSnapshot().state.live, false);
	assert.equal(calls, 5);
	off();
});

test("a change to the address sets the state, and the adapter's own write doesn't loop", () => {
	const { location, writes, go, listeners } = fakeLocation("");
	const store = createHashStore<Record<string, unknown>>(schema, { id: "activity", location, local: ["live"] });
	const versions: number[] = [];
	const off = store.subscribe(() => versions.push(store.getSnapshot().version));
	store.setState({ level: ["warn"], live: true });
	assert.deepEqual(versions, [1]);
	assert.deepEqual(writes, ["level=warn"]);
	// Back to a shared link: the filters follow, and local keys stay.
	go(`at=${from.getTime()}-${to.getTime()}&level=error`);
	assert.deepEqual(store.getSnapshot().state.level, ["error"]);
	assert.deepEqual(store.getSnapshot().state.at, [from, to]);
	assert.equal(store.getSnapshot().state.live, true);
	assert.deepEqual(versions, [1, 2]);
	// The same filters spelled another way change nothing.
	go(`level=error&at=${from.getTime()}-${to.getTime()}&unknown=1`);
	assert.deepEqual(versions, [1, 2]);
	assert.equal(writes.length, 1);
	off();
	assert.equal(listeners.size, 0);
	// Subscribing again reads what the address became meanwhile.
	go("issue=4");
	store.subscribe(() => {});
	assert.equal(store.getSnapshot().state.issue, 4);
	assert.deepEqual(store.getSnapshot().state.level, []);
	store.destroy();
	assert.equal(listeners.size, 0);
});

test("a paused adapter queues changes until it resumes", () => {
	const { location, writes } = fakeLocation("");
	const store = createHashStore<Record<string, unknown>>(schema, { id: "activity", location });
	store.pause();
	assert.equal(store.isPaused(), true);
	store.setState({ level: ["info"] });
	store.setState({ issue: 2 });
	assert.deepEqual(writes, []);
	store.resume();
	assert.deepEqual(writes, ["level=info&issue=2"]);
});

test("sameFilter compares filter values as the table and the store hold them", () => {
	assert.equal(sameFilter(undefined, null), true);
	assert.equal(sameFilter([], undefined), true);
	assert.equal(sameFilter(["error"], ["error"]), true);
	assert.equal(sameFilter(["error"], ["error", "warn"]), false);
	assert.equal(sameFilter([new Date(1), new Date(2)], [new Date(1), new Date(2)]), true);
	assert.equal(sameFilter([new Date(1), new Date(2)], [new Date(1), new Date(3)]), false);
	assert.equal(sameFilter([100, 3000], [100, 3000]), true);
	assert.equal(sameFilter(9, 9), true);
	assert.equal(sameFilter(9, "9"), false);
	assert.equal(sameFilter("JOP-1", undefined), false);
});
