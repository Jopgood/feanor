// The registry of integrations, keyed by name: the only file that imports one (integrations.test.ts
// checks it). The console and GitHub are always registered. Any other integration is registered only
// when its settings are present, so a relay without Linear has no Linear routes, rows, filters or
// notifications.
import type { Env } from "../types/env.ts";
import type { Integration } from "../types/integration.ts";
import { console_ } from "./console.ts";
import { github } from "./github.ts";
import { linear } from "./linear/index.ts";

/** The integrations this relay has set up, by name. */
export function integrations(env: Env): ReadonlyMap<string, Integration> {
	const all = [console_, github, ...(env.LINEAR_CLIENT_ID ? [linear] : [])];
	return new Map(all.map((i) => [i.name, i]));
}
