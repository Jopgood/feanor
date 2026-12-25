// What every webhook route shares.
import { log } from "./log.ts";
import type { Source } from "./types/activity.ts";
import type { Env } from "./types/env.ts";

/** A webhook whose signature didn't check out: 401, and a `webhook.rejected` row. */
export function badSignature(env: Env, ctx: ExecutionContext | undefined, source: Source): Response {
	log(env, ctx, { level: "warn", source, kind: "webhook.rejected", outcome: "failed", message: `Rejected a ${source} webhook: bad signature`, data: { reason: "bad signature", status: 401 } });
	return new Response("bad signature", { status: 401 });
}
