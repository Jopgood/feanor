// The activity log's closed lists (specs/observability.md): levels, sources, outcomes, and the
// kinds, each with the zod schema for its `data`. `kind` is what the console facets and the
// watchdog match on, so a new kind is a code change, reviewed in a pull request.
//
// The `data` schemas are strict rather than loose, unlike the schemas for outside data: they guard
// what Feanor writes, so a field nobody declared (a request body, a prompt) is refused, not stored.
import * as z from "zod";
import type { RowLink } from "./integration.ts";

export const LEVELS = ["debug", "info", "warn", "error"] as const;
export type Level = (typeof LEVELS)[number];

/** What wrote the row: an integration (linear, github), the console, the runner, the relay or the watchdog. */
export const SOURCES = ["linear", "github", "console", "runner", "relay", "watchdog"] as const;
export type Source = (typeof SOURCES)[number];

export const OUTCOMES = ["ok", "skipped", "blocked", "failed", "stopped"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** A watchdog flag's state: open until a later row shows progress on its task, then cleared. */
export const FLAGS = ["open", "cleared"] as const;
export type Flag = (typeof FLAGS)[number];

/** Feanor's own short words: an event or action name, a reason from a template. */
const Word = z.string().max(80);
const Reason = z.string().max(200);
/** An error's text, cut to 300 characters by `errorData` in log.ts. */
const ErrorText = z.string().max(300);
const Status = z.number().int();

export const KIND_DATA = {
	/** A webhook that passed its signature check. `event` and `action` are the sender's names for it. */
	"webhook.received": z.strictObject({ event: Word.optional(), action: Word.optional() }),
	/** A webhook that was understood and needs nothing done, with why. */
	"webhook.ignored": z.strictObject({ event: Word.optional(), action: Word.optional(), reason: Reason }),
	/** A webhook refused before any work: a bad signature or a body that isn't the event's shape. */
	"webhook.rejected": z.strictObject({ reason: Reason, status: Status }),
	/** A `repository_dispatch` GitHub accepted. `event` is a `factory-event`'s kind, such as `stop`. */
	"dispatch.sent": z.strictObject({ event_type: Word, event: Word.optional(), status: Status.optional() }),
	/** A `repository_dispatch` that GitHub refused or that couldn't be sent. */
	"dispatch.failed": z.strictObject({ event_type: Word, event: Word.optional(), status: Status.optional(), error: ErrorText.optional() }),
	"run.started": z.strictObject({ event: Word.optional() }),
	/** `status` is the job's: success, failure or cancelled. */
	"run.finished": z.strictObject({ status: Word }),
	"stage.started": z.strictObject({ model: Word.optional() }),
	"stage.finished": z.strictObject({ result: Word.optional(), model: Word.optional() }),
	"gate.blocked": z.strictObject({ gate: Word, reason: Reason.optional() }),
	"budget.blocked": z.strictObject({ budget_usd: z.number(), spent_usd: z.number() }),
	/** Something a console user did: a task action (reply, approve, retry, stop, review) or a project step. */
	"console.action": z.strictObject({ action: Word, status: Status.optional(), reason: Reason.optional() }),
	"watchdog.flagged": z.strictObject({
		cause: z.enum(["run_not_started", "run_not_ended", "request_unanswered"]),
		conclusion: Word.optional(),
	}),
	/** Something that failed: `where` names the code path, `error` is what was thrown. */
	error: z.strictObject({ where: Word, status: Status.optional(), error: ErrorText.optional() }),
} as const;

export type Kind = keyof typeof KIND_DATA;
export const KINDS = Object.keys(KIND_DATA) as Kind[]; // the keys of the literal above, in order

/** The IDs that tie a row to a task. Every one is optional: a webhook may have none yet. */
export interface ActivityIds {
	/** Where the task came from: linear, github, console, … */
	integration?: string | null;
	/** The integration's account, such as a Linear workspace, for rows with no repository yet. */
	account?: string | null;
	/** The task's ID in its integration, such as JOP-121. */
	external_ref?: string | null;
	/** The integration's conversation, such as a Linear agent session. */
	external_session?: string | null;
	/** `owner/name`; stored lowercased. */
	repo?: string | null;
	/** The tracking issue. */
	issue?: number | null;
	run_id?: string | null;
	stage?: string | null;
	delivery_id?: string | null;
}

interface EntryFields extends ActivityIds {
	level: Level;
	source: Source;
	outcome: Outcome;
	/** From a template, at most 300 characters. It never quotes outside input. */
	message: string;
	duration_ms?: number | null;
	cost_usd?: number | null;
}

/** One row to write: its kind's `data` is typed by the kind. */
export type ActivityEntry = { [K in Kind]: EntryFields & { kind: K; data?: z.input<(typeof KIND_DATA)[K]> } }[Kind];

/** An entry whose `source` (and IDs) may come from a `LogScope`. */
export type ScopedEntry = {
	[K in Kind]: Omit<EntryFields, "source"> & { source?: Source; kind: K; data?: z.input<(typeof KIND_DATA)[K]> };
}[Kind];

/** The same entry before its kind is known to be one of ours (a runner's post, a test). */
export type UncheckedEntry = EntryFields & { kind: string; data?: unknown };

/** What a log call shares across a request: its env-free context and the IDs every row gets. */
export interface LogScope {
	ctx: ExecutionContext | undefined;
	source: Source;
	ids?: ActivityIds;
}

/** Writes a webhook delivery's own rows: that it arrived, and why it needs nothing done. */
export interface WebhookRows {
	received(level: Level): void;
	ignored(reason: string, level: Level): void;
}

// ---------- GET /api/activity (the data-table-filters list shape) ----------

/** A row as `/api/activity` sends it: `at` as ISO, `data` parsed. */
export interface ActivityView {
	id: string;
	at: string;
	level: string;
	source: string;
	kind: string;
	outcome: string;
	integration: string | null;
	account: string | null;
	external_ref: string | null;
	external_session: string | null;
	repo: string | null;
	issue: number | null;
	run_id: string | null;
	stage: string | null;
	delivery_id: string | null;
	duration_ms: number | null;
	cost_usd: number | null;
	message: string;
	data: unknown;
	/** The watchdog flag's state, in the list only; null for a row of any other kind. */
	flag?: Flag | null;
}

/** Grouped counts for a checkbox, or bounds for a slider. */
export interface Facet {
	rows: { value: string | number; total: number }[];
	total: number;
	min?: number;
	max?: number;
}

/** Rows per time bucket, by level. `timestamp` is the bucket's start, in epoch ms. */
export type ChartPoint = { timestamp: number } & Record<Level, number>;

export interface ActivityMeta {
	totalRowCount: number;
	filterRowCount: number;
	facets: Record<string, Facet>;
	chartData: ChartPoint[];
	/** The bucket size the chart used, in ms. */
	intervalMs: number;
}

/**
 * Where a row links, worked out by the relay so the console never builds an integration's URL:
 * the task in its integration (that integration's `describe`), the tracking issue and the Actions run.
 * `trace` is the ID of a finished stage's trace, for the console's own trace page; null on any other row.
 */
export interface ActivityLinks {
	task: RowLink | null;
	issue: string | null;
	run: string | null;
	trace: string | null;
}

/** A row as `/api/activity` sends it, with its links. */
export type LinkedActivityView = ActivityView & { links: ActivityLinks };

export interface ActivityList {
	data: ActivityView[];
	/** Empty with `_meta=false`: the client keeps the first page's. */
	meta: ActivityMeta | Record<string, never>;
	nextCursor: number | null;
	prevCursor: number | null;
}

// ---------- stored rows ----------

/** The `activity` columns in insert order; `activityRow` (log.ts) gives the values in the same order. */
export const ACTIVITY_COLUMNS = [
	"id", "at", "level", "source", "kind", "outcome", "integration", "account", "external_ref", "external_session",
	"repo", "issue", "run_id", "stage", "delivery_id", "duration_ms", "cost_usd", "message", "data",
] as const;

/** A checked row, as the JSON line prints it and the insert stores it. */
export type ActivityRecord = { [C in (typeof ACTIVITY_COLUMNS)[number]]: string | number | null };

/** A SQL fragment and its bound values, in order. */
export interface Sql {
	sql: string;
	params: (string | number)[];
}
