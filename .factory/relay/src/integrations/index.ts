// The registry of integrations, keyed by name. Core code (log.ts, the watchdog, /api/activity)
// imports this file and never a Linear or GitHub module (integrations.test.ts checks it). An
// integration that isn't set up isn't registered, so a relay without Linear has no Linear rows,
// filters or notifications.
import type { Env } from "../types/env.ts";
import type { Integration } from "../types/integration.ts";
import { github } from "./github.ts";
import { linear } from "./linear.ts";

/** The integrations this relay has set up, by name. */
export function integrations(env: Env): ReadonlyMap<string, Integration> {
	const registered = new Map<string, Integration>();
	if (env.LINEAR_CLIENT_ID) registered.set(linear.name, linear);
	if (env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY) registered.set(github.name, github);
	return registered;
}
