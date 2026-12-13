import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { activityRow, checkEntry, log, MAX_MESSAGE, ulid } from "./log.ts";
import { d1, fakeCtx, testEnv } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import type { ActivityEntry, UncheckedEntry } from "./types/activity.ts";

const env = (over: Partial<TestEnv> = {}): TestEnv => ({ DB: d1(), ...over });
const rows = (e: TestEnv) => e.DB.raw.prepare("SELECT * FROM activity ORDER BY id").all();
/** Keeps what `log` prints, so the tests read it and the output stays quiet. */
const lines = (t: TestContext) => {
	const out: string[] = [];
	t.mock.method(console, "log", (line: string) => out.push(line));
	return out;
};

const sent: ActivityEntry = {
	level: "info",
	source: "linear",
	kind: "dispatch.sent",
	outcome: "ok",
	integration: "linear",
	account: "org1",
	external_ref: "JOP-1",
	external_session: "sess1",
	repo: "O/Sandbox",
	issue: 15,
	delivery_id: "d1",
	message: "Dispatched linear-agent to o/sandbox #15",
	data: { event_type: "linear-agent", status: 204 },
};

test("log writes the row with its IDs, lowercases the repository, and prints the same fields as one JSON line", async (t) => {
	const out = lines(t);
	const e = env();
	const ctx = fakeCtx();
	assert.equal(log(e, ctx, sent, 1_800_000_000_000), true);
	await ctx.settled();
	const [row] = rows(e);
	assert.equal(row?.repo, "o/sandbox");
	assert.equal(row?.issue, 15);
	assert.equal(row?.external_ref, "JOP-1");
	assert.equal(row?.delivery_id, "d1");
	assert.equal(row?.at, 1_800_000_000_000);
	assert.deepEqual(JSON.parse(String(row?.data)), { event_type: "linear-agent", status: 204 });
	const printed = JSON.parse(out[0] ?? "{}");
	assert.equal(printed.kind, "dispatch.sent");
	assert.equal(printed.repo, "o/sandbox");
	assert.deepEqual(printed.data, { event_type: "linear-agent", status: 204 });
});

test("log rejects an unknown kind and bad data, and writes nothing", async (t) => {
	const out = lines(t);
	const e = env();
	const unknown: UncheckedEntry = { ...sent, kind: "made.up" };
	assert.equal(log(e, undefined, unknown), false);
	// A field the kind doesn't declare (a body, a prompt) is refused, not stored.
	const extra: UncheckedEntry = { ...sent, data: { event_type: "x", body: "the request" } };
	assert.equal(log(e, undefined, extra), false);
	const wrongType: UncheckedEntry = { ...sent, data: { event_type: 5 } };
	assert.equal(log(e, undefined, wrongType), false);
	const badLevel: UncheckedEntry = { ...sent, level: "loud" as "info" }; // a value outside the type, as a caller's bug would send
	assert.equal(log(e, undefined, badLevel), false);
	assert.equal(rows(e).length, 0);
	assert.ok(out.every((l) => JSON.parse(l).message === "Refused an activity entry"));
	assert.ok(!out.some((l) => l.includes("the request")), "the refused data isn't printed");
	assert.deepEqual(checkEntry({ ...sent, kind: "made.up" }).ok, false);
});

test("debug rows are dropped unless LOG_DEBUG is set", async (t) => {
	lines(t);
	const debug: ActivityEntry = { level: "debug", source: "relay", kind: "error", outcome: "ok", message: "A debugging line", data: { where: "test" } };
	const off = env();
	assert.equal(log(off, undefined, debug), false);
	assert.equal(rows(off).length, 0);
	const zero = env({ LOG_DEBUG: "0" });
	assert.equal(log(zero, undefined, debug), false);
	const on = env({ LOG_DEBUG: "1" });
	assert.equal(log(on, undefined, debug), true);
	assert.equal(rows(on).length, 1);
});

test("a failed insert is printed and never fails the request", async (t) => {
	const out = lines(t);
	const broken = testEnv({ DB: { prepare: () => { throw new Error("D1 is down"); } } as unknown as D1Database }); // only prepare is called
	const ctx = fakeCtx();
	assert.doesNotThrow(() => log(broken, ctx, sent));
	await ctx.settled(); // the insert's promise resolves: the failure is caught
	assert.ok(out.some((l) => JSON.parse(l).message === "Couldn't store an activity row" && l.includes("D1 is down")));
	// With no DB binding at all, the same.
	const none = fakeCtx();
	assert.doesNotThrow(() => log(testEnv(), none, sent));
	await none.settled();
});

test("a message is cut to 300 characters and data past 2 KB is dropped", () => {
	const long = { ...sent, message: "x".repeat(400), data: { event_type: "y".repeat(80) } };
	const row = activityRow(long, { blob: "z".repeat(3000) }, 1);
	assert.equal(String(row.message).length, MAX_MESSAGE);
	assert.equal(row.data, JSON.stringify({ truncated: true }));
});

test("ULIDs sort by time, and in order within one millisecond", () => {
	const a = ulid(1_000);
	const b = ulid(1_000);
	const c = ulid(2_000);
	assert.equal(a.length, 26);
	assert.ok(a < b && b < c, `${a} ${b} ${c}`);
});
