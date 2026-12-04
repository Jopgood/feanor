// Webhook dedup: the `events` table remembers delivery IDs.

/** Records a delivery; false if it was seen before. */
export async function firstDelivery(env, id) {
	const r = await env.DB.prepare("INSERT OR IGNORE INTO events (delivery_id) VALUES (?)").bind(id).run();
	return (r.meta?.changes ?? 0) > 0;
}

/** Forgets a delivery, so the sender's retry is processed. */
export const forgetDelivery = (env, id) =>
	env.DB.prepare("DELETE FROM events WHERE delivery_id = ?").bind(id).run().catch(() => {});
