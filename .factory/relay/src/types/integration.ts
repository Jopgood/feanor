// The seam between Feanor's core and the places tasks come from (specs/observability.md,
// Integrations). Core code (log.ts, the watchdog, /api/activity) reaches an integration only through
// the registry in src/integrations/index.ts, so it never imports a Linear or GitHub module.
import type { Access } from "./access.ts";
import type { ActivityIds } from "./activity.ts";
import type { Env } from "./env.ts";

/** What the watchdog flags (behavior 4). */
export type FlagCause = "run_not_started" | "run_not_ended" | "request_unanswered";

/** The task a flag is about: the IDs of the row that raised it. */
export type IntegrationTask = Pick<ActivityIds, "integration" | "account" | "external_ref" | "external_session" | "repo" | "issue" | "run_id">;

/** A watchdog flag, as an integration tells the person who asked. */
export interface Flag {
	cause: FlagCause;
	/** Feanor's own words for what went wrong and what to do next, from a template. */
	message: string;
	/** The run's conclusion from the Actions API, for `run_not_ended`. */
	conclusion?: string;
}

/** The label and link for a row's `external_ref`, so the console never builds an integration's URL. */
export interface RowLink {
	label: string;
	/** Null when the integration can't link the row from its IDs alone. */
	url: string | null;
}

export interface Integration {
	/** The name rows carry in `integration`, such as "linear". */
	name: string;
	/** The label and link for a row of this integration's tasks, or null when it has nothing to show. */
	describe(row: IntegrationTask): RowLink | null;
	/** Tells the person who asked that something went wrong. Throws when it couldn't. */
	notify(env: Env, access: Access, task: IntegrationTask, flag: Flag): Promise<void>;
}
