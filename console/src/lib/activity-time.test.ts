import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, emptyRange, HOUR, MIN, timePresets } from "./activity-time.ts";

const now = Date.UTC(2026, 11, 14, 12);

test("the presets end now and reach back 15 minutes, an hour, 24 hours and 7 days", () => {
	const presets = timePresets(now);
	assert.deepEqual(
		presets.map((p) => [p.label, now - p.from.getTime(), p.to.getTime()]),
		[
			["Last 15 minutes", 15 * MIN, now],
			["Last hour", HOUR, now],
			["Last 24 hours", DAY, now],
			["Last 7 days", 7 * DAY, now],
		],
	);
});

test("no time range: no wider range to offer", () => {
	assert.deepEqual(emptyRange([], now), { title: "No activity matches these filters", ranged: false, wider: null });
	assert.equal(emptyRange([new Date(now), null], now).ranged, false);
});

test("a preset that ends now is named, and shorter than 7 days offers the last 7 days", () => {
	const r = emptyRange([new Date(now - HOUR), new Date(now)], now + 30_000);
	assert.equal(r.title, "No activity in the last hour");
	assert.equal(r.ranged, true);
	assert.equal(r.wider?.label, "Last 7 days");
	assert.deepEqual(r.wider?.at.map((d) => d.getTime()), [now + 30_000 - 7 * DAY, now + 30_000]);
});

test("a range that ended a while ago isn't named; 7 days or more offers nothing wider", () => {
	assert.equal(emptyRange([new Date(now - 2 * DAY), new Date(now - DAY)], now).title, "No activity in this time range");
	const week = emptyRange([new Date(now - 7 * DAY), new Date(now)], now);
	assert.equal(week.title, "No activity in the last 7 days");
	assert.equal(week.wider, null);
});
