// What the watchdog (src/watchdog.ts) is given: the clock, the integrations to notify, and a way to
// read an Actions run, so it imports no GitHub module itself.
import type { Access } from "./access.ts";
import type { Env } from "./env.ts";
import type { Integration } from "./integration.ts";

export interface WatchdogDeps {
	/** The cron's scheduled time, in epoch ms. */
	now: number;
	/** The integrations to notify; default: the registry for `env`. */
	registry?: ReadonlyMap<string, Integration>;
	/** An Actions run's conclusion, or its status when it has none. Throws when it can't be read. */
	runConclusion(env: Env, access: Access, repo: string, runId: string): Promise<string>;
}

/** What one watchdog pass did, for tests and its own log line. */
export interface WatchdogResult {
	flagged: number;
	notified: number;
	/** Activity rows deleted. */
	pruned: number;
	/** Run traces deleted. */
	traces: number;
	/** New task's images deleted. */
	uploads: number;
}
