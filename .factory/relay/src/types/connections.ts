// What src/data/connections.ts stores, and what the console reads of it.
import type { Capabilities, ConnectionKey, OutputKind, Scope, ScopeNames } from "./integration.ts";

/** A connection's credentials to store, already encrypted. */
export interface NewConnection extends ConnectionKey {
	secretEnc: string;
	refreshEnc: string | null;
	/** Feanor's own user in the integration; null keeps the stored one. */
	botUserId: string | null;
	/** Epoch ms, or null when the token doesn't expire. */
	expiresAt: number | null;
}

/** What a route is for. */
export interface RouteUse {
	/** Requests in its scope start tasks. */
	input: boolean;
	/** The events posted there, in `OUTPUT_EVENTS` order. */
	outputEvents: OutputKind[];
	/** The console's address, for the events' links; null without events. */
	console: string | null;
}

// ---------- what the Integrations page reads (connections-api.ts) ----------

/** One of the user's accounts that has added Feanor, with what it can connect. */
export interface AccountView {
	account: string;
	/** Its name for people; null when it couldn't be read. */
	name: string | null;
	scopes: Scope[];
	/** Why its scopes are missing. */
	error: string | null;
}

/** `GET /api/integrations`: a registered integration. */
export interface IntegrationView {
	name: string;
	displayName: string;
	recommended: boolean;
	can: Capabilities;
	/** Whether a repository is connected to it by scope; the others are always on. */
	connectable: boolean;
	/** Where to add Feanor to an account; takes `?next=`. */
	install: string | null;
	/** Where a user shows which account is theirs; takes `?next=`. */
	identify: string | null;
	scopeNames: ScopeNames | null;
	accounts: AccountView[];
}

/** A scope connected to a repository. */
export interface ConnectionView {
	integration: string;
	account: string;
	scope: string;
	/** Requests there start tasks. */
	input: boolean;
	/** The events posted there. */
	outputEvents: string[];
}

/** `GET /api/repos/:owner/:repo/connections`. */
export interface ConnectionsView {
	/** Whether the user may change them. */
	manage: boolean;
	connections: ConnectionView[];
	/** How many connections are from accounts that aren't the user's, by integration. */
	others: Record<string, number>;
}
