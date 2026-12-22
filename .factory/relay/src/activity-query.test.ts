import assert from "node:assert/strict";
import { test } from "node:test";
import { bucketMs, filterWhere } from "./activity-query.ts";
import { accessWhere } from "./data/access.ts";
import { activityPage, INSERT_ACTIVITY, OPEN_FLAGS, openFlags } from "./data/activity.ts";
import { ACTIVITY_COLUMNS, activityRow } from "./log.ts";
import { parse } from "../../runner/schemas/parse.ts";
import { ActivityQuery } from "./schemas/activity.ts";
import { d1 } from "./testing.ts";
import type { FakeD1 } from "./testing.ts";
import type { Access } from "./types/access.ts";
import type { ActivityEntry, ActivityList, ActivityMeta } from "./types/activity.ts";

const T0 = 1_800_000_000_000;
const MIN = 60_000;

/** A row `min` minutes after T0. */
type Seed = Partial<ActivityEntry> & { min: number; id?: string };

function db(seeds: Seed[]): FakeD1 {
	const DB = d1();
	DB.raw.exec("INSERT INTO workspaces (linear_org_id, app_token_enc) VALUES ('org1', 'x'), ('org2', 'x')");
	// Links play no part in access: org2 linked to o/r still doesn't show org2's rows to o/r's users.
	DB.raw.exec("INSERT INTO links VALUES ('org1', 'team1', '', 'o/r'), ('org2', 'team2', '', 'o/r')");
	const insert = DB.raw.prepare(INSERT_ACTIVITY);
	seeds.forEach((s, i) => {
		const entry: ActivityEntry = { level: "info", source: "relay", kind: "error", outcome: "ok", message: `row ${i}`, data: { where: "test" }, ...s } as ActivityEntry; // the seed's fields over a whole entry
		const row = activityRow(entry, entry.data ?? {}, T0 + s.min * MIN, s.id ?? `ID${String(i).padStart(5, "0")}`);
		insert.run(...ACTIVITY_COLUMNS.map((c) => row[c]));
	});
	return DB;
}

const q = (params: Record<string, string> = {}) => parse(ActivityQuery, params, "test query");
/** A console user who sees `repos`, connected to the Linear workspaces in `accounts`. */
const user = (repos: string[], accounts: string[] = []): Access => ({ kind: "user", login: "me", repos, accounts });
const page = (DB: FakeD1, params: Record<string, string> = {}, access: Access = user(["o/r"], ["org1"])) => activityPage(access, DB, q(params), T0 + 1000 * MIN);
const metaOf = (l: ActivityList): ActivityMeta => {
	assert.ok("facets" in l.meta, "the page has meta");
	return l.meta as ActivityMeta; // checked just above
};
const facet = (l: ActivityList, key: string) => Object.fromEntries((metaOf(l).facets[key]?.rows ?? []).map((r) => [r.value, r.total]));

const world: Seed[] = [
	{ min: 1, repo: "o/r", issue: 1, level: "info", kind: "webhook.received", source: "linear", integration: "linear", external_ref: "JOP-1", data: {} },
	{ min: 2, repo: "o/r", issue: 1, level: "info", kind: "dispatch.sent", source: "linear", integration: "linear", external_ref: "JOP-1", data: { event_type: "linear-agent" } },
	{ min: 3, repo: "o/r", issue: 1, level: "warn", kind: "stage.finished", source: "runner", stage: "triage", run_id: "55", duration_ms: 1000, data: {} },
	{ min: 4, repo: "o/r", issue: 2, level: "error", kind: "stage.finished", source: "runner", stage: "implement", run_id: "56", duration_ms: 9000, outcome: "failed", data: {} },
	{ min: 5, repo: "o/r", issue: 2, level: "info", kind: "console.action", source: "console", outcome: "blocked", data: { action: "stop" } },
	// Another repository's rows: never returned to a session that can't see it.
	{ min: 6, repo: "o/secret", issue: 1, level: "error", kind: "stage.finished", source: "runner", stage: "triage", duration_ms: 50_000, data: {} },
	// No repository yet: shown to those whose accounts include the row's (Connect Linear).
	{ min: 7, account: "org1", level: "warn", kind: "webhook.ignored", source: "linear", data: { reason: "team not linked" } },
	{ min: 8, account: "org2", level: "warn", kind: "webhook.ignored", source: "linear", data: { reason: "team not linked" } },
];

test("access: only the session's repositories, and rows with no repository from one of the session's accounts", async () => {
	const DB = db(world);
	const all = await page(DB);
	assert.deepEqual(all.data.map((r) => r.message), ["row 6", "row 4", "row 3", "row 2", "row 1", "row 0"]);
	assert.equal(metaOf(all).totalRowCount, 6);
	assert.deepEqual(facet(all, "repo"), { "o/r": 5 });
	// Whatever the filters, the other repository stays out.
	const filters: Record<string, string>[] = [{ repo: "o/secret" }, { repo: "O/Secret,o/r" }, { issue: "1", stage: "triage" }, { duration: "40000-60000" }, { level: "error" }];
	for (const params of filters) {
		const l = await page(DB, params);
		assert.ok(l.data.every((r) => r.repo !== "o/secret" && r.account !== "org2"), JSON.stringify(params));
		assert.equal(metaOf(l).totalRowCount, 6);
	}
	// Nothing at all for a session that sees no repository and has connected no account.
	assert.equal((await page(DB, {}, user([]))).data.length, 0);
	// No repository but Linear connected: only that workspace's rows with no repository.
	assert.deepEqual((await page(DB, {}, user([], ["org1"]))).data.map((r) => r.message), ["row 6"]);
	// The repositories without Linear connected: no rows with no repository at all.
	assert.ok((await page(DB, {}, user(["o/r"]))).data.every((r) => r.repo === "o/r"));
	// Both repositories and both workspaces: every row.
	assert.equal((await page(DB, {}, user(["o/r", "o/secret"], ["org1", "org2"]))).data.length, 8);
	// A run sees its repository's rows only; the system sees all.
	assert.ok((await page(DB, {}, { kind: "run", repo: "o/secret", runId: null })).data.every((r) => r.repo === "o/secret"));
	assert.equal((await page(DB, {}, { kind: "system", why: "test" })).data.length, 8);
});

test("each filter narrows the rows", async () => {
	const DB = db(world);
	const ids = async (params: Record<string, string>) => (await page(DB, params)).data.map((r) => r.message).sort();
	assert.deepEqual(await ids({ level: "error,warn" }), ["row 2", "row 3", "row 6"]);
	assert.deepEqual(await ids({ source: "console" }), ["row 4"]);
	assert.deepEqual(await ids({ kind: "stage.finished" }), ["row 2", "row 3"]);
	assert.deepEqual(await ids({ outcome: "blocked,failed" }), ["row 3", "row 4"]);
	assert.deepEqual(await ids({ integration: "linear" }), ["row 0", "row 1"]);
	assert.deepEqual(await ids({ repo: "O/R" }), ["row 0", "row 1", "row 2", "row 3", "row 4"]);
	assert.deepEqual(await ids({ stage: "implement" }), ["row 3"]);
	assert.deepEqual(await ids({ issue: "2" }), ["row 3", "row 4"]);
	assert.deepEqual(await ids({ external_ref: "JOP-1" }), ["row 0", "row 1"]);
	assert.deepEqual(await ids({ run: "55" }), ["row 2"]);
	assert.deepEqual(await ids({ run_id: "56" }), ["row 3"]);
	assert.deepEqual(await ids({ duration: "500-2000" }), ["row 2"]);
	assert.deepEqual(await ids({ duration_ms: "5000-10000" }), ["row 3"]);
	assert.deepEqual(await ids({ at: `${T0 + 2 * MIN}-${T0 + 4 * MIN}` }), ["row 1", "row 2", "row 3"]);
	assert.deepEqual(await ids({ level: "error", issue: "2" }), ["row 3"]);
	assert.equal(metaOf(await page(DB, { level: "warn" })).filterRowCount, 2);
});

test("three-pass facets: the duration slider's bounds don't move with its own value; the rest follow every filter", async () => {
	const DB = db(world);
	const open = await page(DB);
	const dragged = await page(DB, { duration: "500-2000" });
	const bounds = (l: ActivityList) => {
		const f = metaOf(l).facets.duration_ms;
		return { min: f?.min, max: f?.max };
	};
	assert.deepEqual(bounds(open), { min: 1000, max: 9000 });
	assert.deepEqual(bounds(dragged), { min: 1000, max: 9000 });
	// A checkbox filter does narrow the slider's bounds (pass 2).
	assert.deepEqual(bounds(await page(DB, { stage: "triage" })), { min: 1000, max: 1000 });
	// Checkbox facets follow the slider too (pass 3).
	assert.deepEqual(facet(open, "level"), { info: 3, warn: 2, error: 1 });
	assert.deepEqual(facet(dragged, "level"), { warn: 1 });
	assert.deepEqual(Object.keys(metaOf(open).facets).sort(), ["duration_ms", "flag", "integration", "kind", "level", "outcome", "repo", "source", "stage"]);
});

test("chart buckets follow the range: a minute up to an hour, 15 minutes up to a day, then an hour", async () => {
	assert.equal(bucketMs(30 * MIN), MIN);
	assert.equal(bucketMs(60 * MIN), MIN);
	assert.equal(bucketMs(6 * 60 * MIN), 15 * MIN);
	assert.equal(bucketMs(3 * 24 * 60 * MIN), 60 * MIN);
	const DB = db([
		{ min: 0, repo: "o/r", level: "info" },
		{ min: 0.5, repo: "o/r", level: "error" },
		{ min: 20, repo: "o/r", level: "warn" },
		{ min: 300, repo: "o/r", level: "info" },
		{ min: 3000, repo: "o/r", level: "info" },
	]);
	const hour = metaOf(await page(DB, { at: `${T0}-${T0 + 60 * MIN}` }));
	assert.equal(hour.intervalMs, MIN);
	assert.equal(hour.chartData.length, 61); // every minute, zeros included
	assert.deepEqual(hour.chartData[0], { timestamp: T0, debug: 0, info: 1, warn: 0, error: 1 });
	assert.equal(hour.chartData.find((p) => p.timestamp === T0 + 20 * MIN)?.warn, 1);
	const day = metaOf(await page(DB, { at: `${T0}-${T0 + 24 * 60 * MIN}` }));
	assert.equal(day.intervalMs, 15 * MIN);
	assert.deepEqual(day.chartData[0], { timestamp: T0, debug: 0, info: 1, warn: 0, error: 1 });
	assert.equal(day.chartData.find((p) => p.timestamp === T0 + 300 * MIN)?.info, 1);
	// No range: the rows' own span, here over two days, in hours.
	const span = metaOf(await page(DB));
	assert.equal(span.intervalMs, 60 * MIN);
	assert.equal(span.chartData.reduce((n, p) => n + p.info + p.warn + p.error, 0), 5);
});

test("cursors page back with next and forward with prev, never splitting rows that share a time", async () => {
	// 12 rows; rows 4 to 7 share one minute.
	const mins = [1, 2, 3, 4, 5, 5, 5, 5, 6, 7, 8, 9];
	const DB = db(mins.map((min) => ({ min, repo: "o/r" })));
	const seen: string[] = [];
	let cursor: number | null = null;
	let pages = 0;
	do {
		const params: Record<string, string> = { size: "3" };
		if (cursor !== null) params.cursor = String(cursor);
		const l = await page(DB, params);
		seen.push(...l.data.map((r) => r.id));
		const times = l.data.map((r) => Date.parse(r.at));
		assert.ok(l.data.length <= 3 || new Set(times).size === 1, "a page over size is one tied group");
		cursor = l.nextCursor;
		pages++;
	} while (cursor !== null && pages < 20);
	assert.equal(seen.length, 12);
	assert.equal(new Set(seen).size, 12);
	assert.deepEqual(seen, [...seen].sort().reverse(), "newest first, ties by ID");

	// prev: the rows newer than the cursor, still newest first, and prevCursor moves to the newest.
	const back = await page(DB, { cursor: String(T0 + 6 * MIN), direction: "prev", size: "2" });
	assert.deepEqual(back.data.map((r) => Date.parse(r.at)), [T0 + 8 * MIN, T0 + 7 * MIN]);
	assert.equal(back.prevCursor, T0 + 8 * MIN);
	assert.equal(back.nextCursor, null);
	// A Live poll that finds nothing keeps its cursor.
	const nothing = await page(DB, { cursor: String(T0 + 9 * MIN), direction: "prev" });
	assert.deepEqual(nothing.data, []);
	assert.equal(nothing.prevCursor, T0 + 9 * MIN);
});

test("sort=at.asc pages oldest first, forward with next and back with prev, never splitting ties", async () => {
	const mins = [1, 2, 3, 4, 5, 5, 5, 5, 6, 7, 8, 9];
	const DB = db(mins.map((min) => ({ min, repo: "o/r" })));
	const seen: string[] = [];
	let cursor: number | null = null;
	let pages = 0;
	do {
		const params: Record<string, string> = { size: "3", sort: "at.asc" };
		if (cursor !== null) params.cursor = String(cursor);
		const l = await page(DB, params);
		seen.push(...l.data.map((r) => r.id));
		assert.ok(l.data.length <= 3 || new Set(l.data.map((r) => r.at)).size === 1, "a page over size is one tied group");
		cursor = l.nextCursor;
		pages++;
	} while (cursor !== null && pages < 20);
	assert.equal(seen.length, 12);
	assert.deepEqual(seen, [...seen].sort(), "oldest first, ties by ID");

	// prev: the rows before the cursor, still oldest first.
	const back = await page(DB, { sort: "at.asc", cursor: String(T0 + 6 * MIN), direction: "prev", size: "4" });
	assert.deepEqual(back.data.map((r) => Date.parse(r.at)), [5, 5, 5, 5].map((m) => T0 + m * MIN));
	assert.equal(back.nextCursor, null);
	// The last page has no next.
	assert.equal((await page(DB, { sort: "at.asc" })).nextCursor, null);
});

const FLAG_ROW = { kind: "watchdog.flagged", source: "watchdog", level: "error", outcome: "failed", data: { cause: "run_not_started" } } as const;

test("flag=open is the flags with no later ok row on their task or conversation, within the access", async () => {
	const DB = db([
		{ min: 1, repo: "o/r", issue: 1, message: "cleared", ...FLAG_ROW },
		{ min: 2, repo: "o/r", issue: 1, message: "progress", outcome: "ok" },
		{ min: 3, repo: "o/r", issue: 1, message: "flagged again", ...FLAG_ROW },
		{ min: 4, repo: "o/r", issue: 2, message: "open", ...FLAG_ROW },
		// Neither a failure on its task, nor progress on another task, clears it.
		{ min: 5, repo: "o/r", issue: 2, message: "failure", outcome: "failed" },
		{ min: 6, repo: "o/r", issue: 3, message: "other task", outcome: "ok" },
		{ min: 7, repo: "o/secret", issue: 1, message: "secret", ...FLAG_ROW },
		// No task yet: its conversation clears it.
		{ min: 8, account: "org1", external_session: "s1", message: "answered", ...FLAG_ROW },
		{ min: 9, account: "org1", external_session: "s1", message: "reply", outcome: "ok" },
		{ min: 10, account: "org1", external_session: "s2", message: "unanswered", ...FLAG_ROW },
	]);
	const messages = async (params: Record<string, string>, access?: Access) => (await page(DB, params, access)).data.map((r) => r.message);
	assert.deepEqual(await messages({ flag: "open" }), ["unanswered", "open", "flagged again"]);
	assert.deepEqual(await messages({ flag: "open", _meta: "false", repo: "o/r" }), ["open", "flagged again"]);
	assert.deepEqual(await messages({ flag: "cleared" }), ["answered", "cleared"]);
	assert.deepEqual(await messages({ flag: "open", repo: "o/secret" }), []);
	assert.deepEqual(await messages({ flag: "open" }, user(["o/secret"])), ["secret"]);
	assert.equal(metaOf(await page(DB, { flag: "open" })).filterRowCount, 3);
	// The same rule as the watchdog's own list.
	assert.deepEqual((await openFlags(user(["o/r"], ["org1"]), DB)).map((r) => r.message), ["unanswered", "open", "flagged again"]);
	// Every listed row says its state, and the facet counts them.
	const all = await page(DB);
	assert.deepEqual(Object.fromEntries(all.data.map((r) => [r.message, r.flag])), {
		unanswered: "open", reply: null, answered: "cleared", "other task": null, failure: null, open: "open", "flagged again": "open", progress: null, cleared: "cleared",
	});
	assert.deepEqual(facet(all, "flag"), { open: 3, cleared: 2 });
});

test("scope=task counts the total over the task's rows, and only those the access sees", async () => {
	const DB = db(world);
	const total = async (params: Record<string, string>) => metaOf(await page(DB, params)).totalRowCount;
	assert.equal(await total({ scope: "task", repo: "o/r", issue: "1", level: "warn" }), 3);
	assert.equal(await total({ scope: "task", repo: "o/secret", issue: "1" }), 0);
	assert.equal(await total({ repo: "o/r", issue: "1" }), 6);
	assert.equal(await total({ scope: "task" }), 6); // no task named
});

test("the open flags are found through the (kind, at) index, not by reading the log", () => {
	const DB = db([]);
	const seen = accessWhere(user(["o/r"], ["org1"]));
	const plan = DB.raw.prepare(`EXPLAIN QUERY PLAN SELECT * FROM (${OPEN_FLAGS}) WHERE ${seen.sql}`).all(...seen.params).map((r) => String(r.detail));
	assert.ok(plan.some((d) => /SEARCH f USING INDEX activity_open/.test(d)), plan.join("\n"));
	assert.ok(plan.some((d) => /SEARCH a USING INDEX activity_task/.test(d)), plan.join("\n"));
});

test("_meta=false skips the meta block but still pages", async () => {
	const DB = db(world);
	const l = await page(DB, { _meta: "false", size: "2" });
	assert.deepEqual(l.meta, {});
	assert.equal(l.data.length, 2);
	assert.notEqual(l.nextCursor, null);
});

test("the SQL binds every value", () => {
	const where = filterWhere(q({ level: "error'); DROP TABLE activity; --", issue: "3", external_ref: "x' OR 1=1", duration: "1-2", at: "3-4" }));
	const sql = [...where.other, ...where.slider].map((p) => p.sql).join(" ");
	assert.ok(!sql.includes("DROP") && !sql.includes("OR 1=1"), sql);
	assert.ok(!accessWhere(user(["o/r'; --"], ["org'; --"])).sql.includes("o/r"));
	assert.ok(!accessWhere(user(["o/r'; --"], ["org'; --"])).sql.includes("org"));
});

test("the query parameters: lists, ranges, size and sort", () => {
	assert.deepEqual(q({ level: "error, warn,," }).level, ["error", "warn"]);
	assert.deepEqual(q({ at: "1-2" }).at, { from: 1, to: 2 });
	assert.equal(q({ size: "1000" }).size, 200);
	assert.equal(q({ uuid: "x", live: "true" }).size, undefined); // unknown parameters are ignored
	const bads: Record<string, string>[] = [{ size: "0" }, { issue: "x" }, { duration: "5" }, { sort: "level.asc" }, { sort: "at" }, { direction: "up" }, { cursor: "soon" }];
	for (const bad of bads)
		assert.throws(() => q(bad), JSON.stringify(bad));
});
