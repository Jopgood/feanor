import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

test("D1 migration applies to an empty database", () => {
	const db = new DatabaseSync(":memory:");
	db.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
	const tables = db.prepare("select name from sqlite_master where type='table'").all().map((r) => r.name);
	for (const t of ["workspaces", "installations", "links", "sessions", "events"]) assert.ok(tables.includes(t));
});
