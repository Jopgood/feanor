// What src/data/connections.ts stores.
import type { ConnectionKey } from "./integration.ts";

/** A connection's credentials to store, already encrypted. */
export interface NewConnection extends ConnectionKey {
	secretEnc: string;
	refreshEnc: string | null;
	/** Feanor's own user in the integration; null keeps the stored one. */
	botUserId: string | null;
	/** Epoch ms, or null when the token doesn't expire. */
	expiresAt: number | null;
}
