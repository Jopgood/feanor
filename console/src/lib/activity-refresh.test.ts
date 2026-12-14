import assert from "node:assert/strict";
import { test } from "node:test";
import { choiceLabel, readChoice, refreshMs } from "./activity-refresh.ts";

test("the stored choice reads back, and anything else is Off", () => {
	for (const c of ["live", "off", "10s", "30s", "1m", "5m"] as const) assert.equal(readChoice(c), c);
	for (const s of [null, "", "2m", "LIVE"]) assert.equal(readChoice(s), "off", String(s));
});

test("only Refresh every has an interval; Live and Off reload nothing on a timer", () => {
	assert.equal(refreshMs("10s"), 10_000);
	assert.equal(refreshMs("30s"), 30_000);
	assert.equal(refreshMs("1m"), 60_000);
	assert.equal(refreshMs("5m"), 300_000);
	assert.equal(refreshMs("live"), null);
	assert.equal(refreshMs("off"), null);
	assert.equal(choiceLabel("live"), "Live");
	assert.equal(choiceLabel("1m"), "Every 1m");
	assert.equal(choiceLabel("off"), "Refresh off");
});
