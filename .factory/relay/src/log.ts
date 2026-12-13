// The activity log's one writer (specs/observability.md). `log(env, ctx, entry)` checks the entry
// against its kind's schema, inserts it into D1's `activity` table with `ctx.waitUntil`, so the
// response never waits on it, and prints the same fields as one JSON line for Workers Logs (and
// whatever a self-hoster exports them to). A failed insert is printed and never fails the request.
//
// A message is Feanor's own template. It never quotes a request body, prompt, reply, issue text,
// token or secret; what a row needs beyond its IDs goes in `data`, which its kind's schema bounds.
import * as z from "zod";
import { errorText } from "./errors.ts";
import { KIND_DATA, LEVELS, OUTCOMES, SOURCES } from "./types/activity.ts";
import type { ActivityEntry, ActivityIds, Kind, LogScope, ScopedEntry, UncheckedEntry } from "./types/activity.ts";
import type { Env } from "./types/env.ts";

export const MAX_MESSAGE = 300;
export const MAX_DATA_BYTES = 2048;

const Id = z.string().max(200).nullish();
/** Every field but `data`, which its kind checks. */
const Fields = z.object({
	level: z.enum(LEVELS),
	source: z.enum(SOURCES),
	kind: z.string(),
	outcome: z.enum(OUTCOMES),
	message: z.string().min(1),
	integration: Id,
	account: Id,
	external_ref: Id,
	external_session: Id,
	repo: Id,
	issue: z.number().int().nonnegative().nullish(),
	run_id: Id,
	stage: Id,
	delivery_id: Id,
	duration_ms: z.number().int().nonnegative().nullish(),
	cost_usd: z.number().nonnegative().nullish(),
});

const isKind = (k: string): k is Kind => Object.hasOwn(KIND_DATA, k);

/** Whether debug rows are kept: the `LOG_DEBUG` var, off unless set to something other than 0 or false. */
export const debugOn = (env: Pick<Env, "LOG_DEBUG">): boolean => Boolean(env.LOG_DEBUG) && !["0", "false"].includes(String(env.LOG_DEBUG).toLowerCase());

// ---------- ULIDs: 48 bits of time, 80 random, Crockford base32 ----------

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
let last = { at: -1, random: 0n };

/** A ULID for `at`. Two in the same millisecond count up from the first, so they sort in order. */
export function ulid(at: number = Date.now()): string {
	let random: bigint;
	if (at === last.at) random = (last.random + 1n) & ((1n << 80n) - 1n);
	else {
		const bytes = crypto.getRandomValues(new Uint8Array(10));
		random = bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n);
	}
	last = { at, random };
	let time = "";
	for (let t = at, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = (B32[t % 32] ?? "0") + time;
	let rand = "";
	for (let r = random, i = 0; i < 16; i++, r >>= 5n) rand = (B32[Number(r & 31n)] ?? "0") + rand;
	return time + rand;
}

// ---------- rows ----------

/** The columns in insert order; `activityRow` gives the values in the same order. */
export const ACTIVITY_COLUMNS = [
	"id", "at", "level", "source", "kind", "outcome", "integration", "account", "external_ref", "external_session",
	"repo", "issue", "run_id", "stage", "delivery_id", "duration_ms", "cost_usd", "message", "data",
] as const;
export const INSERT_ACTIVITY = `INSERT INTO activity (${ACTIVITY_COLUMNS.join(", ")}) VALUES (${ACTIVITY_COLUMNS.map((_, i) => `?${i + 1}`).join(", ")})`;

/** A checked row, as the JSON line prints it and the insert stores it. */
export type ActivityRecord = { [C in (typeof ACTIVITY_COLUMNS)[number]]: string | number | null };

/** Checks an entry: its fields, its kind (one of ours), and its `data` against that kind's schema. */
export function checkEntry(entry: UncheckedEntry): { ok: true; data: unknown } | { ok: false; error: string } {
	const fields = Fields.safeParse(entry);
	if (!fields.success) return { ok: false, error: z.prettifyError(fields.error) };
	if (!isKind(entry.kind)) return { ok: false, error: `unknown kind ${JSON.stringify(entry.kind.slice(0, 60))}` };
	const data = KIND_DATA[entry.kind].safeParse(entry.data ?? {});
	if (!data.success) return { ok: false, error: `${entry.kind} data: ${z.prettifyError(data.error)}` };
	return { ok: true, data: data.data };
}

/** The row for a checked entry: the message cut to 300 characters, `data` dropped past 2 KB. */
export function activityRow(entry: UncheckedEntry, data: unknown, at: number, id: string = ulid(at)): ActivityRecord {
	let json = data && typeof data === "object" && Object.keys(data).length ? JSON.stringify(data) : null;
	if (json && new TextEncoder().encode(json).length > MAX_DATA_BYTES) json = JSON.stringify({ truncated: true });
	return {
		id,
		at,
		level: entry.level,
		source: entry.source,
		kind: entry.kind,
		outcome: entry.outcome,
		integration: entry.integration ?? null,
		account: entry.account ?? null,
		external_ref: entry.external_ref ?? null,
		external_session: entry.external_session ?? null,
		repo: entry.repo?.toLowerCase() ?? null,
		issue: entry.issue ?? null,
		run_id: entry.run_id ?? null,
		stage: entry.stage ?? null,
		delivery_id: entry.delivery_id ?? null,
		duration_ms: entry.duration_ms ?? null,
		cost_usd: entry.cost_usd ?? null,
		message: entry.message.length > MAX_MESSAGE ? `${entry.message.slice(0, MAX_MESSAGE - 1)}…` : entry.message,
		data: json,
	};
}

/** Prints a row as one JSON line, with `data` as an object, so Workers Logs can filter on its fields. */
const print = (row: ActivityRecord): void => console.log(JSON.stringify({ ...row, data: row.data ? JSON.parse(String(row.data)) : undefined }));

/** A line about the log itself, when an entry is refused or its insert fails. Never a row. */
const printProblem = (message: string, error: string): void =>
	console.log(JSON.stringify({ at: Date.now(), level: "error", source: "relay", kind: "error", outcome: "failed", message, data: { where: "log", error: error.slice(0, 300) } }));

/**
 * Writes one activity row. False when it was refused (an unknown kind or bad `data`, printed) or
 * dropped (a `debug` row without `LOG_DEBUG`); true when it was printed and its insert started.
 * The insert is handed to `ctx.waitUntil`; without a ctx (tests) it runs on its own. Never throws.
 */
export function log(env: Env, ctx: ExecutionContext | undefined, entry: ActivityEntry | UncheckedEntry, now: number = Date.now()): boolean {
	const checked = checkEntry(entry);
	if (!checked.ok) {
		printProblem("Refused an activity entry", checked.error);
		return false;
	}
	if (entry.level === "debug" && !debugOn(env)) return false;
	const row = activityRow(entry, checked.data, now);
	print(row);
	// Started at once: a failure before the first await (no DB binding) is caught like one after it.
	const insert = (async () => {
		await env.DB.prepare(INSERT_ACTIVITY).bind(...ACTIVITY_COLUMNS.map((c) => row[c])).run();
	})().catch((e: unknown) => printProblem("Couldn't store an activity row", errorText(e)));
	ctx?.waitUntil(insert);
	return true;
}

/** `log` with a scope's ctx, source and IDs; the entry's own fields win. */
export const logIn = (env: Env, scope: LogScope, entry: ScopedEntry): boolean =>
	log(env, scope.ctx, { ...scope.ids, ...entry, source: entry.source ?? scope.source });

/** A scope with more IDs. */
export const withIds = (scope: LogScope, ids: ActivityIds): LogScope => ({ ...scope, ids: { ...scope.ids, ...ids } });

/** `data` for an `error` row: where it happened and what was thrown, cut to 300 characters. */
export const errorData = (where: string, e: unknown, status?: number): { where: string; error: string; status?: number } => ({
	where,
	error: errorText(e).slice(0, 300),
	...(status === undefined ? {} : { status }),
});

/** A name a sender gave (an event, an action), kept only if it is a plain word, for messages and `data`. */
export const word = (s: string | null | undefined): string | undefined => (s && /^[\w.:/-]{1,60}$/.test(s) ? s : undefined);
