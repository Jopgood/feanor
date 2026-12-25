import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, duration, speaker } from "./format.ts";

test("ago and duration", () => {
	const now = Date.parse("2026-11-28T12:00:00Z");
	assert.equal(ago("2026-11-28T11:56:00Z", now), "4m ago");
	assert.equal(ago("2026-11-27T11:00:00Z", now), "1d ago");
	assert.equal(ago(null), "-");
	assert.equal(duration(95), "1m 35s");
	assert.equal(duration(7500), "2h 5m");
});

test("speaker names who wrote a thread entry", () => {
	assert.deepEqual(speaker("factory/spec", "Hi"), { name: "Factory · spec", text: "Hi" });
	assert.deepEqual(speaker("requester", "James (in Linear): ok"), { name: "James", text: "ok" });
	assert.deepEqual(speaker("requester", "james (in Console): a (in b): c"), { name: "james", text: "a (in b): c" });
	assert.deepEqual(speaker("requester", "@ann: Bob (in Slack): ok"), { name: "ann", text: "Bob (in Slack): ok" });
	assert.deepEqual(speaker("requester", "@jopgood: yes"), { name: "jopgood", text: "yes" });
});
