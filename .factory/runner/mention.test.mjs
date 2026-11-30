import assert from "node:assert/strict";
import { test } from "node:test";
import { isMention } from "./mention.mjs";

test("plain @feanor and @factory match, case-insensitively", () => {
	assert.ok(isMention("hi @feanor please"));
	assert.ok(isMention("@Factory go"));
	assert.ok(isMention("ok\n@factory"));
});

test("lookalikes do not match", () => {
	assert.ok(!isMention("@factoryx"));
	assert.ok(!isMention("mail me@factory.com"));
	assert.ok(!isMention("@feanors"));
	assert.ok(!isMention(undefined));
});

test("a Linear mention link matches only the configured app user", () => {
	const cfg = { appUserId: "abc-123" };
	assert.ok(isMention("[feanor](https://linear.app/acme/profiles/abc-123) hi", cfg));
	assert.ok(!isMention("[bob](https://linear.app/acme/profiles/zzz) hi", cfg));
	assert.ok(!isMention("[x](https://linear.app/acme/profiles/abc-123)", {}));
});
