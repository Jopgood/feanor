// Webhook dedup: the `events` table remembers delivery IDs. Deliveries name no repository, so these
// take no access.
import type { Env } from "../types/env.ts";

/** Records a delivery; false if it was seen before. */
export async function firstDelivery(env: Env, id: string): Promise<boolean> {
	const r = await env.DB.prepare("INSERT OR IGNORE INTO events (delivery_id) VALUES (?)").bind(id).run();
	return (r.meta?.changes ?? 0) > 0;
}

/**
 * How long an unfinished claim holds. Work after the response gets at most 30 s (`waitUntil`), so
 * a claim this old that isn't done died with its Worker. Linear retries after about a minute.
 */
export const STALE_CLAIM_SECONDS = 45;

/**
 * Claims a delivery for work that finishes later: true for a new delivery, or for one whose earlier
 * claim never finished and is stale. False for a delivery that is done or still being worked on.
 * Mark it with `finishDelivery`, or `forgetDelivery` to let the sender's retry through.
 */
export async function claimDelivery(env: Env, id: string): Promise<boolean> {
	const r = await env.DB.prepare(
		`INSERT INTO events (delivery_id, done) VALUES (?1, 0)
		 ON CONFLICT(delivery_id) DO UPDATE SET received_at = datetime('now')
		 WHERE done = 0 AND received_at < datetime('now', ?2)`,
	).bind(id, `-${STALE_CLAIM_SECONDS} seconds`).run();
	return (r.meta?.changes ?? 0) > 0;
}

/** Marks a claimed delivery done, so a retry of it is a duplicate. */
export const finishDelivery = (env: Env, id: string): Promise<unknown> =>
	env.DB.prepare("UPDATE events SET done = 1 WHERE delivery_id = ?").bind(id).run().catch(() => {});

/** Forgets a delivery, so the sender's retry is processed. */
export const forgetDelivery = (env: Env, id: string): Promise<unknown> =>
	env.DB.prepare("DELETE FROM events WHERE delivery_id = ?").bind(id).run().catch(() => {});
