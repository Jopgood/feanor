import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { agentConfig, githubAuth } from "./config.js";

test("single mode reads env", async () => {
	const env = { GITHUB_REPO: "o/r", GITHUB_TOKEN: "t", LINEAR_WEBHOOK_SECRET: "s" };
	assert.deepEqual(await githubAuth(env), { repo: "o/r", token: "t" });
	const cfg = await agentConfig(env, "w");
	assert.equal(cfg.name, "feanor");
	assert.equal(cfg.webhookSecret, "s");
});

test("hosted githubAuth reads env until the GitHub App lands", async () => {
	assert.deepEqual(await githubAuth({ FEANOR_MODE: "hosted", GITHUB_REPO: "o/r", GITHUB_TOKEN: "t" }), { repo: "o/r", token: "t" });
});

test("D1 migration applies to an empty database", () => {
	const db = new DatabaseSync(":memory:");
	db.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
	const tables = db.prepare("select name from sqlite_master where type='table'").all().map((r) => r.name);
	for (const t of ["workspaces", "installations", "links", "sessions", "events"]) assert.ok(tables.includes(t));
});
