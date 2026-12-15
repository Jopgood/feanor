import assert from "node:assert/strict";
import { test } from "node:test";
import { formatQuery, parseQuery, sameFilter } from "./activity-query.ts";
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
