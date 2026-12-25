// The Integrations page's data (the relay's connections-api.ts, specs/integrations.md, behavior 7):
// the integrations this relay has, with the user's own accounts and what they can connect, and one
// repository's connections. Neither polls: they change only here, or on another site the user comes
// back from.
import { mutationOptions, type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiFailure, get, ONCE, repoApi, send } from "./client.ts";
import { keys } from "./keys.ts";
import { invalidateProject } from "./projects.ts";

const Named = { id: z.string(), name: z.string(), key: z.string().optional() };
/** What an integration routes by, such as a Linear team, with what is inside it (its projects). */
export const Scope = z.looseObject({ ...Named, children: z.array(z.looseObject(Named)) });
export type Scope = z.infer<typeof Scope>;

/** One of the user's accounts that has added Feanor. */
export const Account = z.looseObject({ account: z.string(), name: z.string().nullable(), scopes: z.array(Scope), error: z.string().nullable() });
export type Account = z.infer<typeof Account>;

export const Integration = z.looseObject({
	name: z.string(),
	displayName: z.string(),
	recommended: z.boolean(),
	can: z.looseObject({ start: z.boolean(), converse: z.boolean(), output: z.boolean(), steps: z.boolean(), attachments: z.boolean() }),
	/** Whether a repository is connected to it by scope; the others are always on. */
	connectable: z.boolean(),
	/** Where to add Feanor to an account, and where to show which account is the user's. */
	install: z.string().nullable(),
	identify: z.string().nullable(),
	scopeNames: z.looseObject({ scope: z.string(), child: z.string(), whole: z.string() }).nullable(),
	accounts: z.array(Account),
});
export type Integration = z.infer<typeof Integration>;

/** `GET /api/integrations`. */
export const Integrations = z.looseObject({ integrations: z.array(Integration) });

export const Connection = z.looseObject({ integration: z.string(), account: z.string(), scope: z.string(), input: z.boolean(), outputEvents: z.array(z.string()) });
export type Connection = z.infer<typeof Connection>;

/** How many of a repository's connections are from accounts that aren't the user's, by integration. */
const Others = z.record(z.string(), z.number());

/** `GET /api/repos/:owner/:repo/connections`. */
export const Connections = z.looseObject({ manage: z.boolean(), connections: z.array(Connection), others: Others });
export type Connections = z.infer<typeof Connections>;

export const integrationsQuery = () =>
	queryOptions({ queryKey: keys.integrations(), queryFn: ({ signal }) => get("/api/integrations", Integrations, signal), ...ONCE });

export const connectionsQuery = (repo: string) =>
	queryOptions({ queryKey: keys.repo(repo).connections(), queryFn: ({ signal }) => get(repoApi(repo, "connections"), Connections, signal), ...ONCE });

/** What a changed connection changes: the repository's connections, and its place in the project list. */
const invalidateConnections = (client: QueryClient, repo: string) =>
	Promise.all([client.invalidateQueries({ queryKey: keys.repo(repo).connections(), exact: true }), invalidateProject(client, repo)]);

const Saved = z.looseObject({ connections: z.array(Connection), others: Others, moved: z.string().nullable() });
/**
 * A scope to connect, as an input unless `input` is false, and the events it is told about. `replaces`
 * is the scope of the connection it changes.
 */
export type ConnectionSave = { integration: string; account: string; scope: string; input?: boolean; outputEvents?: string[]; replaces?: string; confirm?: boolean };

/**
 * Connects a scope to the repository, or changes a connection's scope. A scope connected to another
 * repository comes back as `{ linkedTo }` (null once saved), and only moves when called again with `confirm`.
 */
export const connectMutation = (client: QueryClient, repo: string) =>
	mutationOptions({
		mutationFn: async (c: ConnectionSave): Promise<{ linkedTo: string | null; moved: string | null }> => {
			try {
				return { linkedTo: null, moved: (await send("PUT", repoApi(repo, "connections"), Saved, c)).moved };
			} catch (e) {
				const linkedTo = e instanceof ApiFailure && e.status === 409 ? e.body?.linkedTo : undefined;
				if (typeof linkedTo === "string") return { linkedTo, moved: null };
				throw e;
			}
		},
		onSuccess: async ({ linkedTo, moved }) => {
			if (linkedTo !== null) return;
			await Promise.all([invalidateConnections(client, repo), moved && client.invalidateQueries({ queryKey: keys.repo(moved).connections(), exact: true })]);
		},
	});

const Disconnected = z.looseObject({ deleted: z.number(), others: Others });

/** Disconnects one scope, or every connection from the user's accounts when none is given. */
export const disconnectMutation = (client: QueryClient, repo: string) =>
	mutationOptions({
		mutationFn: (c: Pick<Connection, "integration" | "account" | "scope"> | null) => {
			const query = c ? `?${new URLSearchParams({ integration: c.integration, account: c.account, scope: c.scope })}` : "";
			return send("DELETE", repoApi(repo, "connections") + query, Disconnected);
		},
		onSuccess: () => invalidateConnections(client, repo),
	});

export const useConnect = (repo: string) => useMutation(connectMutation(useQueryClient(), repo));
export const useDisconnect = (repo: string) => useMutation(disconnectMutation(useQueryClient(), repo));
