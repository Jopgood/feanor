// Access for each kind (specs/data-access-layer.md, Validation: Relay, access).
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { consoleCookie, consoleCookieWithOrg, readConsoleSession } from "../console-session.ts";
import { d1, reply } from "../testing.ts";
import type { FakeD1, TestEnv } from "../testing.ts";
import type { Access } from "../types/access.ts";
import type { FetchFn } from "../types/fetch.ts";
import { AccessError, accessWhere, canSee, mustSee, repoWhere, runAccess, systemAccess } from "./access.ts";
import { clearVisibleCache, userAccess, visibleRepos } from "./user-access.ts";

beforeEach(() => clearVisibleCache());

const KEY = "k";
const user = (repos: string[], accounts: string[] = []): Access => ({ kind: "user", login: "me", repos, accounts });
const run = runAccess({ repo: "O/A", runId: "77" });
const system = systemAccess("test");

/** A fake GitHub answering the user's push check: `push` lists the repositories they can push to. */
const github = (push: string[], seen: string[] = []): FetchFn => async (url) => {
	const repo = url.replace("https://api.github.com/repos/", "");
	seen.push(repo);
	return reply({ permissions: { pull: true, push: push.includes(repo) } });
};

async function session(e: TestEnv, org?: string) {
	const c = (await consoleCookie(e, { login: "me", id: 1, token: "user-token" })).split(";")[0] ?? "";
	const s = readConsoleSession(e, new Request("https://x", { headers: { cookie: c } }));
	assert.ok(s);
	if (!org) return s;
	const withOrg = readConsoleSession(e, new Request("https://x", { headers: { cookie: consoleCookieWithOrg(e, s, org).split(";")[0] ?? "" } }));
	assert.ok(withOrg);
	return withOrg;
}

/** The rows of `activity` that `access` sees through `accessWhere`, by message. */
function seen(db: FakeD1, access: Access): string[] {
	const where = accessWhere(access);
	return db.raw.prepare(`SELECT message FROM activity WHERE ${where.sql} ORDER BY message`).all(...where.params).map((r) => String(r.message));
}

function activityDb(): FakeD1 {
	const db = d1();
	const row = (message: string, repo: string | null, account: string | null) =>
		db.raw.prepare("INSERT INTO activity (id, at, level, source, kind, outcome, account, repo, message) VALUES (?, 1, 'info', 'relay', 'error', 'ok', ?, ?, ?)").run(message, account, repo, message);
	row("a", "o/a", "org1");
	row("b", "o/b", "org1");
	row("no repo, org1", null, "org1");
	row("no repo, org2", null, "org2");
	row("no repo, no account", null, null);
	return db;
}

test("userAccess: a repository with the App installed and push access is visible, with no links row", async () => {
	const e: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: KEY };
	e.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/a'), (1, 'o/b')");
	// A link alone gives nothing: o/linked has no installation.
	e.DB.raw.exec("INSERT INTO workspaces (linear_org_id, app_token_enc) VALUES ('org1', 'x')");
	e.DB.raw.exec("INSERT INTO links VALUES ('org1', 't', '', 'o/linked')");
	const checked: string[] = [];
	const a = await userAccess(e, await session(e, "org1"), github(["o/a", "o/linked"], checked));
	assert.deepEqual(a, { kind: "user", login: "me", repos: ["o/a"], accounts: ["org1"] });
	// Only installed repositories are checked with GitHub; o/b, without push, is dropped.
	assert.deepEqual(checked.sort(), ["o/a", "o/b"]);
});

test("userAccess: no accounts without Connect Linear, and the push check is cached per user", async () => {
	const e: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: KEY };
	e.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/a')");
	const checked: string[] = [];
	const s = await session(e);
	assert.deepEqual(await userAccess(e, s, github(["o/a"], checked), 1_000), { kind: "user", login: "me", repos: ["o/a"], accounts: [] });
	assert.deepEqual(await visibleRepos(e, s, github([], checked), 2_000), ["o/a"]);
	assert.equal(checked.length, 1);
});

test("canSee: a user's repositories without case, and a row with no repository only from one of their accounts", () => {
	const u = user(["O/A"], ["org1"]);
	assert.ok(canSee(u, "o/a") && canSee(u, "O/a"));
	assert.ok(!canSee(u, "o/b"));
	assert.ok(canSee(u, null, "org1"));
	assert.ok(!canSee(u, null, "org2"));
	assert.ok(!canSee(u, null, null));
	// A row with a repository is decided by the repository, not the account.
	assert.ok(!canSee(u, "o/b", "org1"));
});

test("canSee: a run sees its token's repository only; the system sees everything", () => {
	assert.equal(run.kind === "run" && run.repo, "o/a");
	assert.ok(canSee(run, "o/a") && canSee(run, "O/A"));
	assert.ok(!canSee(run, "o/b") && !canSee(run, null, "org1") && !canSee(run, null));
	assert.ok(canSee(system, "o/b") && canSee(system, null, null));
	assert.throws(() => mustSee(run, "o/b"), (e: unknown) => e instanceof AccessError && e.status === 404 && e.message === "Not found.");
	assert.doesNotThrow(() => mustSee(run, "o/a"));
});

test("accessWhere: a user's repositories and, with no repository, their accounts' rows", () => {
	const db = activityDb();
	assert.deepEqual(seen(db, user(["o/a"], ["org1"])), ["a", "no repo, org1"]);
	// A matching and a non-matching account for the rows with no repository.
	assert.deepEqual(seen(db, user(["o/a"], ["org2"])), ["a", "no repo, org2"]);
	assert.deepEqual(seen(db, user(["o/a"])), ["a"]);
	assert.deepEqual(seen(db, user([], [])), []);
	assert.deepEqual(seen(db, user(["O/B"], ["org1", "org2"])), ["b", "no repo, org1", "no repo, org2"]);
});

test("accessWhere: a run sees its repository's rows, the system every row", () => {
	const db = activityDb();
	assert.deepEqual(seen(db, run), ["a"]);
	assert.deepEqual(seen(db, system), ["a", "b", "no repo, no account", "no repo, org1", "no repo, org2"]);
});

test("repoWhere: the same rule on a table where every row has a repository, without case", () => {
	const db = d1();
	db.raw.exec("INSERT INTO installations VALUES (1, 'o/a'), (1, 'O/B')");
	const repos = (a: Access) => {
		const w = repoWhere(a);
		return db.raw.prepare(`SELECT repo FROM installations WHERE ${w.sql} ORDER BY repo`).all(...w.params).map((r) => String(r.repo));
	};
	assert.deepEqual(repos(user(["o/b"])), ["O/B"]);
	assert.deepEqual(repos(run), ["o/a"]);
	assert.deepEqual(repos(system), ["O/B", "o/a"]);
	assert.deepEqual(repos(user([], ["org1"])), []);
});

test("every filter binds its values", () => {
	const evil = user(["o/a') OR 1=1 --"], ["org' OR 1=1 --"]);
	for (const w of [accessWhere(evil), repoWhere(evil), accessWhere(runAccess({ repo: "x' OR 1=1 --", runId: null }))]) assert.ok(!w.sql.includes("1=1"), w.sql);
});
