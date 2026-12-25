import assert from "node:assert/strict";
import { test } from "node:test";
import relay from "./index.ts";
import { log } from "./log.ts";
import { ActivityRow } from "./schemas/activity.ts";
import { d1, fakeCtx } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import { systemAccess } from "./data/access.ts";
import type { ActivityEntry } from "./types/activity.ts";
import type { Flag, Integration, IntegrationTask } from "./types/integration.ts";
import type { WatchdogDeps } from "./types/watchdog.ts";
import { openFlags, prune, retentionDays, runWatchdog } from "./watchdog.ts";

/** The tests call the handlers as the entry points do, with a system access. */
const SYSTEM = systemAccess("test");

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 14, 9, 0);

/** An integration that records what it was told; `fail` makes notify throw. */
function fake(name: string, fail = false) {
	const told: { task: IntegrationTask; flag: Flag }[] = [];
	const integration: Integration = {
		name,
		displayName: name,
		can: { start: false, converse: false, output: false, steps: false, attachments: false, reread: false },
		post: async () => {},
		describe: () => null,
		async notify(_env, _access, task, flag) {
			told.push({ task, flag });
			if (fail) throw new Error("down");
		},
	};
	return { integration, told };
}

function setup(retention?: string) {
	const env: TestEnv = { DB: d1(), ...(retention === undefined ? {} : { ACTIVITY_RETENTION_DAYS: retention }) };
	const linear = fake("linear");
	const github = fake("github");
	const conclusions: string[] = [];
	const deps = (now: number, over: Partial<WatchdogDeps> = {}): WatchdogDeps => ({
		now,
		registry: new Map([[linear.integration.name, linear.integration], [github.integration.name, github.integration]]),
		runConclusion: async (_env, _access, repo, runId) => {
			conclusions.push(`${repo} ${runId}`);
			return "cancelled";
		},
		...over,
	});
	const add = (at: number, entry: Omit<ActivityEntry, "level" | "outcome" | "message"> & Partial<Pick<ActivityEntry, "level" | "outcome" | "message">>) =>
		// The test's entries are whole once the defaults are in; their kinds' data are checked by log().
		log(env, undefined, { level: "info", outcome: "ok", message: "m", ...entry } as ActivityEntry, at);
	const rows = () => env.DB.raw.prepare("SELECT * FROM activity ORDER BY at, id").all().map((r) => ActivityRow.parse(r));
	const flags = () => rows().filter((r) => r.kind === "watchdog.flagged");
	/** One pass, with its rows written before it returns. */
	const pass = async (now: number, over: Partial<WatchdogDeps> = {}) => {
		const ctx = fakeCtx();
		const r = await runWatchdog(env, SYSTEM, ctx, deps(now, over));
		await ctx.settled();
		return r;
	};
	return { env, linear, github, conclusions, add, rows, flags, pass };
}

const task = { repo: "o/r", issue: 7 };
const dispatch = (event = "retry") => ({ ...task, source: "console" as const, kind: "dispatch.sent" as const, integration: "github", data: { event_type: "factory-event", event } });

test("run never started: a dispatch with no run.started within 10 minutes is flagged once, and its integration told once", async () => {
	const w = setup();
	w.add(T0, dispatch());
	await w.pass(T0 + 9 * MIN);
	assert.equal(w.flags().length, 0, "not before 10 minutes");
	const r = await w.pass(T0 + 11 * MIN);
	assert.deepEqual(r, { flagged: 1, notified: 1, pruned: 0, traces: 0, uploads: 0 });
	const [flag] = w.flags();
	assert.equal(flag?.source, "watchdog");
	assert.equal(flag?.level, "error");
	assert.equal(flag?.repo, "o/r");
	assert.equal(flag?.issue, 7);
	assert.equal(flag?.integration, "github");
	assert.deepEqual(JSON.parse(flag?.data ?? "{}"), { cause: "run_not_started" });
	assert.equal(w.github.told.length, 1);
	assert.equal(w.github.told[0]?.flag.cause, "run_not_started");
	assert.match(w.github.told[0]?.flag.message ?? "", /retry it from the Feanor console/);
	// The next passes raise nothing new.
	await w.pass(T0 + 16 * MIN);
	await w.pass(T0 + 21 * MIN);
	assert.equal(w.flags().length, 1);
	assert.equal(w.github.told.length, 1);
	assert.equal(w.linear.told.length, 0);
});

test("run never started: a run that started, a stop, or a run still going on the task isn't flagged", async () => {
	const started = setup();
	started.add(T0, dispatch());
	started.add(T0 + 2 * MIN, { ...task, source: "runner", kind: "run.started", run_id: "1" });
	await started.pass(T0 + 11 * MIN);
	assert.equal(started.flags().length, 0);

	const stop = setup();
	stop.add(T0, dispatch("stop"));
	// A row from before `factory-event`.
	stop.add(T0 + 1, { ...dispatch(), data: { event_type: "console-stop" } });
	await stop.pass(T0 + 11 * MIN);
	assert.equal(stop.flags().length, 0, "a stop runs no stage");

	const queued = setup();
	queued.add(T0 - 30 * MIN, { ...task, source: "runner", kind: "run.started", run_id: "1" });
	queued.add(T0, dispatch("replied"));
	await queued.pass(T0 + 11 * MIN);
	assert.equal(queued.flags().length, 0, "the new run waits behind the one still going");
});

test("a later ok row clears a flag, and a new miss on the task flags it again", async () => {
	const w = setup();
	w.add(T0, dispatch());
	await w.pass(T0 + 11 * MIN);
	assert.equal((await openFlags(SYSTEM, w.env.DB)).length, 1);
	w.add(T0 + 12 * MIN, { ...task, source: "runner", kind: "run.started", run_id: "1" });
	assert.equal((await openFlags(SYSTEM, w.env.DB)).length, 0);
	// A row on another task doesn't clear it.
	const other = setup();
	other.add(T0, dispatch());
	await other.pass(T0 + 11 * MIN);
	other.add(T0 + 12 * MIN, { repo: "o/r", issue: 8, source: "runner", kind: "run.started", run_id: "2" });
	assert.equal((await openFlags(SYSTEM, other.env.DB)).length, 1);
	// After the run ends, a new dispatch that never starts is a new flag.
	w.add(T0 + 20 * MIN, { ...task, source: "runner", kind: "run.finished", run_id: "1", data: { status: "success" } });
	w.add(T0 + 30 * MIN, dispatch("replied"));
	await w.pass(T0 + 41 * MIN);
	assert.equal(w.flags().length, 2);
	assert.equal(w.github.told.length, 2);
});

test("run never ended: a run.started with no run.finished 130 minutes on is flagged once, with GitHub's conclusion", async () => {
	const w = setup();
	w.add(T0, { ...task, source: "runner", kind: "run.started", run_id: "555", integration: "linear", external_session: "s1" });
	await w.pass(T0 + 129 * MIN);
	assert.equal(w.flags().length, 0);
	await w.pass(T0 + 131 * MIN);
	await w.pass(T0 + 136 * MIN);
	const flags = w.flags();
	assert.equal(flags.length, 1);
	assert.equal(flags[0]?.run_id, "555");
	assert.deepEqual(JSON.parse(flags[0]?.data ?? "{}"), { cause: "run_not_ended", conclusion: "cancelled" });
	assert.match(flags[0]?.message ?? "", /never reported its end \(GitHub: cancelled\)/);
	assert.deepEqual(w.conclusions, ["o/r 555"]);
	assert.equal(w.linear.told.length, 1);
	assert.equal(w.linear.told[0]?.task.external_session, "s1");
	assert.equal(w.linear.told[0]?.flag.conclusion, "cancelled");
	// A run that reported its end isn't flagged.
	const ended = setup();
	ended.add(T0, { ...task, source: "runner", kind: "run.started", run_id: "556" });
	ended.add(T0 + 60 * MIN, { ...task, source: "runner", kind: "run.finished", run_id: "556", data: { status: "failure" }, outcome: "failed", level: "error" });
	await ended.pass(T0 + 131 * MIN);
	assert.equal(ended.flags().length, 0);
});

test("run never ended: when the run can't be read, the flag is raised without its conclusion", async () => {
	const w = setup();
	w.add(T0, { ...task, source: "runner", kind: "run.started", run_id: "9" });
	await w.pass(T0 + 131 * MIN, {
		runConclusion: async () => {
			throw new Error("installation token for o/r: 401");
		},
	});
	const flags = w.flags();
	assert.equal(flags.length, 1);
	assert.deepEqual(JSON.parse(flags[0]?.data ?? "{}"), { cause: "run_not_ended" });
	assert.ok(w.rows().some((r) => r.kind === "error" && r.level === "warn" && r.source === "watchdog"));
});

test("request left unanswered: an integration's request with nothing on its conversation after 2 minutes", async () => {
	const w = setup();
	const linear = { source: "linear" as const, integration: "linear", account: "org1", external_ref: "JOP-1", external_session: "s1" };
	w.add(T0, { ...linear, kind: "webhook.received", data: { event: "AgentSessionEvent", action: "created" } });
	// The delivery's own debug line is not an answer (and is dropped without LOG_DEBUG anyway).
	w.add(T0 + 1000, { ...linear, kind: "webhook.received", level: "debug", data: {} });
	await w.pass(T0 + 1 * MIN);
	assert.equal(w.flags().length, 0);
	await w.pass(T0 + 3 * MIN);
	await w.pass(T0 + 8 * MIN);
	const flags = w.flags();
	assert.equal(flags.length, 1);
	assert.equal(flags[0]?.external_session, "s1");
	assert.equal(flags[0]?.external_ref, "JOP-1");
	assert.equal(w.linear.told.length, 1);
	assert.deepEqual(w.linear.told[0]?.task, { integration: "linear", account: "org1", external_ref: "JOP-1", external_session: "s1", repo: null, issue: null, run_id: null });

	// A dispatch on the same session is an answer; so is a refusal.
	const answered = setup();
	answered.add(T0, { ...linear, kind: "webhook.received", data: {} });
	answered.add(T0 + 5000, { ...linear, ...task, source: "linear", kind: "dispatch.sent", data: { event_type: "factory-event", event: "requested" } });
	answered.add(T0, { ...linear, external_session: "s2", kind: "webhook.received", data: {} });
	answered.add(T0 + 5000, { ...linear, external_session: "s2", kind: "webhook.ignored", outcome: "skipped", data: { reason: "team not linked" } });
	await answered.pass(T0 + 3 * MIN);
	assert.equal(answered.flags().length, 0);
});

test("a failed notification is a warn row and isn't retried; an integration that isn't registered isn't told", async () => {
	const w = setup();
	const broken = fake("github", true);
	w.add(T0, dispatch());
	const r = await w.pass(T0 + 11 * MIN, { registry: new Map([["github", broken.integration]]) });
	assert.deepEqual(r, { flagged: 1, notified: 0, pruned: 0, traces: 0, uploads: 0 });
	const warn = w.rows().find((row) => row.kind === "error");
	assert.equal(warn?.level, "warn");
	assert.equal(warn?.repo, "o/r");
	assert.match(warn?.message ?? "", /couldn't notify github/);
	await w.pass(T0 + 16 * MIN, { registry: new Map([["github", broken.integration]]) });
	assert.equal(broken.told.length, 1, "not retried");

	const none = setup();
	none.add(T0, dispatch());
	const quiet = await none.pass(T0 + 11 * MIN, { registry: new Map() });
	assert.deepEqual(quiet, { flagged: 1, notified: 0, pruned: 0, traces: 0, uploads: 0 });
	assert.ok(!none.rows().some((row) => row.kind === "error"));
});

test("pruning: rows older than ACTIVITY_RETENTION_DAYS go, default 30, and 0 keeps every row", async () => {
	assert.equal(retentionDays({}), 30);
	assert.equal(retentionDays({ ACTIVITY_RETENTION_DAYS: "0" }), 0);
	assert.equal(retentionDays({ ACTIVITY_RETENTION_DAYS: "7" }), 7);
	assert.equal(retentionDays({ ACTIVITY_RETENTION_DAYS: "soon" }), 30);
	const DAY = 86_400_000;
	for (const [retention, kept] of [[undefined, 2], ["0", 3], ["7", 1]] as const) {
		const w = setup(retention);
		w.add(T0 - 40 * DAY, { source: "relay", kind: "error", level: "error", outcome: "failed", data: { where: "x" } });
		w.add(T0 - 10 * DAY, { source: "relay", kind: "error", level: "error", outcome: "failed", data: { where: "x" } });
		w.add(T0 - 1 * DAY, { source: "relay", kind: "error", level: "error", outcome: "failed", data: { where: "x" } });
		const r = await w.pass(T0);
		assert.equal(w.rows().length, kept, `retention ${retention ?? "default"}`);
		assert.equal(r.pruned, 3 - kept);
	}
	const env: TestEnv = { DB: d1(), ACTIVITY_RETENTION_DAYS: "0" };
	assert.equal(await prune(env, SYSTEM, T0), 0);
});

test("the Worker's scheduled handler runs the watchdog at the cron's time", async () => {
	const w = setup();
	w.add(T0 - 40 * 86_400_000, { source: "relay", kind: "error", level: "error", outcome: "failed", data: { where: "x" } });
	w.add(T0, dispatch());
	const ctx = fakeCtx();
	relay.scheduled({ scheduledTime: T0 + 11 * MIN, cron: "*/5 * * * *", noRetry: () => {} }, w.env, ctx);
	await ctx.settled();
	await ctx.settled(); // the rows the pass wrote in its own waitUntil
	assert.equal(w.flags().length, 1);
	assert.ok(w.rows().every((r) => r.at >= T0), "pruned");
});
