// 0009_integrations.sql: every workspace, link and session comes across, and the old tables stay
// usable for a rollback (specs/integrations.md, Tables).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { systemAccess } from "./data/access.ts";
import {
	connectionRow, deleteAccountRoutes, deleteConnection, deleteInstallationRoutes, deleteRepoRoutes, deleteRoutes, findConnection,
	otherAccountRoutes, putConnection, repoForScope, routedAccounts, routesOf, saveRoute,
} from "./data/connections.ts";
import { originOf, originOfRef, ownsRef, saveOrigin } from "./data/origins.ts";
import { d1 } from "./testing.ts";
import type { FakeD1 } from "./testing.ts";
import type { ConnectionKey, Origin } from "./types/integration.ts";

const SYSTEM = systemAccess("test");
const BEFORE = ["0001_init.sql", "0002_agent.sql", "0003_steps.sql", "0004_events_done.sql", "0005_budgets.sql", "0006_activity.sql", "0007_traces.sql", "0008_reviews.sql"];
const run = (db: FakeD1, file: string) => db.raw.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
/** 0009, and the later ones this Worker's statements need. */
const migrate = (db: FakeD1) => ["0009_integrations.sql", "0010_standalone.sql", "0011_steps_outputs.sql"].forEach((file) => run(db, file));
const rows = (db: FakeD1, sql: string) => db.raw.prepare(sql).all().map((r) => ({ ...r }));
const at = (account: string): ConnectionKey => ({ integration: "linear", account });
const OLD = {
	workspaces: "SELECT linear_org_id, app_token_enc, refresh_token_enc, app_user_id, expires_at FROM workspaces ORDER BY 1",
	links: "SELECT * FROM links ORDER BY 1, 2, 3",
	sessions: "SELECT * FROM sessions ORDER BY 1",
};
/** The new tables, as the old ones would hold them. */
const NEW = {
	workspaces: "SELECT account AS linear_org_id, secret_enc AS app_token_enc, refresh_enc AS refresh_token_enc, bot_user_id AS app_user_id, expires_at FROM connections ORDER BY 1",
	links: `SELECT account AS linear_org_id, iif(instr(scope, '/'), substr(scope, 1, instr(scope, '/') - 1), scope) AS linear_team_id,
		iif(instr(scope, '/'), substr(scope, instr(scope, '/') + 1), '') AS linear_project_id, repo FROM routes JOIN connections ON id = connection_id ORDER BY 1, 2, 3`,
	sessions: "SELECT external_ref AS linear_issue_id, repo, issue AS tracking_issue, external_session AS agent_session_id FROM task_origins ORDER BY 1",
};
/** Asserts that the old and the new tables hold the same. */
function same(db: FakeD1, when: string): void {
	for (const t of ["workspaces", "links", "sessions"] as const) assert.deepEqual(rows(db, NEW[t]), rows(db, OLD[t]), `${t} ${when}`);
}

function seeded(): FakeD1 {
	const db = d1(BEFORE);
	db.raw.exec(`INSERT INTO workspaces VALUES ('org1', 'tok1', 'ref1', '2026-01-02 03:04:05', 'app1', 1234), ('org2', 'tok2', NULL, '2026-02-03 04:05:06', NULL, NULL);
		INSERT INTO links VALUES ('org1', 'team1', '', 'O/R'), ('org1', 'team1', 'proj1', 'o/proj'), ('org2', 'team9', '', 'o/r');
		INSERT INTO sessions VALUES ('iss1', 'o/r', 7, 's1'), ('iss2', 'o/r', 7, 's2'), ('iss3', 'o/r', NULL, NULL)`);
	return db;
}

test("every workspace, link and session reads back through the new tables", async () => {
	const db = seeded();
	const old = Object.values(OLD).map((sql) => rows(db, sql));
	migrate(db);
	assert.deepEqual(Object.values(OLD).map((sql) => rows(db, sql)), old, "the old tables are untouched");
	same(db, "after the copy");

	assert.deepEqual({ ...(await connectionRow(db, at("org1"))) }, {
		id: "linear:org1", integration: "linear", account: "org1", secret_enc: "tok1", refresh_enc: "ref1", bot_user_id: "app1", expires_at: 1234, created_at: "2026-01-02 03:04:05",
	});
	assert.deepEqual(await findConnection(db, at("org2")), { id: "linear:org2", integration: "linear", account: "org2" });
	// A link is an input route with no output events.
	assert.deepEqual(rows(db, "SELECT DISTINCT input, output_events FROM routes"), [{ input: 1, output_events: "" }]);
	assert.equal(await repoForScope(SYSTEM, db, at("org1"), ["team1/proj1", "team1"]), "o/proj", "the project's link wins");
	assert.equal(await repoForScope(SYSTEM, db, at("org1"), ["team1/other", "team1"]), "O/R", "else the team's");
	assert.equal(await repoForScope(SYSTEM, db, at("org1"), ["team9"]), null, "another workspace's team");
	assert.deepEqual((await routesOf(SYSTEM, db, at("org1"), "o/r")).map((r) => r.scope), ["team1"]);
	assert.deepEqual(await routedAccounts(SYSTEM, db, "linear", "o/r"), ["org1", "org2"]);
	assert.equal(await otherAccountRoutes(SYSTEM, db, "linear", ["org1"], "o/r"), 1);

	assert.deepEqual(await originOfRef(SYSTEM, db, "linear", "iss2"), { integration: "linear", repo: "o/r", issue: 7, ref: "iss2", session: "s2", thread: null, account: null, url: null });
	assert.equal((await originOfRef(SYSTEM, db, "linear", "iss3"))?.issue, null);
	assert.equal((await originOf(SYSTEM, db, "o/r", 7))?.ref, "iss1", "the first of two issues that share a tracking issue, as before");
	assert.equal(await ownsRef(SYSTEM, db, "linear", "o/r", ["x", "iss1"]), true);
});

test("the Worker before this one still works on the migrated database, and what it writes comes across", () => {
	const db = seeded();
	migrate(db);
	// Its own statements (045ccc9:src/data/linear.ts and sessions.ts).
	const putWorkspace = db.raw.prepare(`INSERT INTO workspaces (linear_org_id, app_token_enc, refresh_token_enc, app_user_id, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)
		ON CONFLICT(linear_org_id) DO UPDATE SET app_token_enc = ?2, refresh_token_enc = ?3, app_user_id = COALESCE(?4, app_user_id), expires_at = ?5`);
	putWorkspace.run("org1", "tok1b", "ref1b", null, 5678); // a refreshed token
	putWorkspace.run("org3", "tok3", null, "app3", null);
	same(db, "after its workspaces");
	assert.equal(rows(db, "SELECT refresh_enc FROM connections WHERE account = 'org1'")[0]?.refresh_enc, "ref1b");
	const saveLink = db.raw.prepare(`INSERT INTO links (linear_org_id, linear_team_id, linear_project_id, repo) VALUES (?1,?2,?3,?4)
		ON CONFLICT(linear_org_id, linear_team_id, linear_project_id) DO UPDATE SET repo = ?4`);
	saveLink.run("org1", "team1", "proj1", "o/moved");
	saveLink.run("org3", "team3", "", "o/new");
	db.raw.exec("DELETE FROM links WHERE linear_org_id = 'org1' AND linear_project_id = ''");
	same(db, "after its links");
	const saveSession = db.raw.prepare(`INSERT INTO sessions (linear_issue_id, repo, tracking_issue, agent_session_id) VALUES (?1,?2,?3,?4)
		ON CONFLICT(linear_issue_id) DO UPDATE SET tracking_issue = ?3, agent_session_id = ?4`);
	saveSession.run("iss3", "o/r", 9, "s3");
	saveSession.run("iss4", "o/r", 10, "s4");
	same(db, "after its sessions");
	db.raw.exec("DELETE FROM workspaces WHERE linear_org_id = 'org1'");
	same(db, "after it removed a workspace");
	assert.equal(rows(db, "SELECT * FROM routes WHERE connection_id = 'linear:org1'").length, 0);
});

// Without the triggers, so each write has to reach both by itself; with them, so they don't get in the way.
for (const triggers of [false, true])
	test(`this Worker writes the old tables too, ${triggers ? "with" : "without"} the migration's triggers`, async () => {
		const db = seeded();
		migrate(db);
		if (!triggers) for (const { name } of rows(db, "SELECT name FROM sqlite_master WHERE type = 'trigger'")) db.raw.exec(`DROP TRIGGER ${name}`);
		db.raw.exec("INSERT INTO installations VALUES (9, 'o/x'), (9, 'o/y')");

		await putConnection(db, { ...at("org1"), secretEnc: "tok1c", refreshEnc: "ref1c", botUserId: null, expiresAt: 99 });
		await putConnection(db, { ...at("org4"), secretEnc: "tok4", refreshEnc: null, botUserId: "app4", expiresAt: null });
		assert.equal((await connectionRow(db, at("org1")))?.bot_user_id, "app1", "a missing user ID keeps the stored one");
		same(db, "after putConnection");
		await saveRoute(SYSTEM, db, at("org1"), "team1", "o/x");
		await saveRoute(SYSTEM, db, at("org4"), "team4/proj4", "o/x");
		await saveRoute(SYSTEM, db, at("org4"), "team4", "o/y");
		await saveRoute(SYSTEM, db, at("org4"), "team5", "o/z");
		await saveRoute(SYSTEM, db, at("org4"), "team6", "o/keep");
		same(db, "after saveRoute");
		assert.equal(await deleteRoutes(SYSTEM, db, at("org1"), "o/x"), 1, "it counts the routes once");
		same(db, "after deleteRoutes");
		await saveRoute(SYSTEM, db, at("org4"), "team7", "o/x");
		assert.equal(await deleteRoutes(SYSTEM, db, at("org4"), "o/x", "team7"), 1, "only the one scope");
		same(db, "after deleting one scope");
		await deleteRepoRoutes(SYSTEM, db, ["o/z"]);
		await deleteRepoRoutes(SYSTEM, db, []);
		same(db, "after deleteRepoRoutes");
		await deleteInstallationRoutes(SYSTEM, db, 9);
		same(db, "after deleteInstallationRoutes");
		assert.deepEqual(rows(db, "SELECT scope FROM routes WHERE connection_id = 'linear:org4'"), [{ scope: "team6" }]);

		const origin: Origin & { ref: string } = { integration: "linear", repo: "O/R", issue: 11, ref: "iss5", session: "s5", thread: null, account: "org1" };
		await saveOrigin(SYSTEM, db, origin);
		await saveOrigin(SYSTEM, db, { ...origin, repo: "o/else", session: "s6" });
		assert.deepEqual(await originOfRef(SYSTEM, db, "linear", "iss5"), { ...origin, repo: "o/r", session: "s6", url: null }, "a task stays in the repository it started in");
		same(db, "after saveOrigin");
		await deleteAccountRoutes(SYSTEM, db, at("org4"));
		await deleteConnection(db, at("org2")); // its route goes with it
		same(db, "after deleting a connection");

		// Another integration's rows never reach Linear's tables.
		await putConnection(db, { integration: "slack", account: "T1", secretEnc: "s", refreshEnc: null, botUserId: null, expiresAt: null });
		await saveRoute(SYSTEM, db, { integration: "slack", account: "T1" }, "C1", "o/r");
		await saveOrigin(SYSTEM, db, { ...origin, integration: "slack", ref: "t1" });
		assert.equal(rows(db, "SELECT * FROM workspaces WHERE linear_org_id = 'T1'").length + rows(db, "SELECT * FROM sessions WHERE linear_issue_id = 't1'").length, 0);
	});
