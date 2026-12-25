// The Integrations page (specs/integrations.md, behavior 7): which integrations this relay has, and
// what each repository is connected to. Called from api.ts after the console session check.
//
//   GET    /api/integrations                       what is registered, with the user's own accounts and their scopes
//   GET    /api/repos/:owner/:repo/connections     the repository's connections
//   PUT    /api/repos/:owner/:repo/connections     {integration, account, scope, replaces?, confirm?}: connect, or change one
//   DELETE /api/repos/:owner/:repo/connections     ?integration=&account=&scope= for one, or every one from the user's accounts
//
// Anyone who sees the repository reads them; changing them needs `canManage`, as Add a project does.
// A user connects only their own accounts (`access.accounts`). Of another account's connections, such
// as a second Linear workspace's, only a count is told.
import { parseBody } from "./body.ts";
import { deleteRoutes, findConnection, otherAccountRoutes, repoForScope, routesOf, saveRoute } from "./data/connections.ts";
import { StatusError } from "./errors.ts";
import { errorData, log } from "./log.ts";
import { integrations } from "./integrations/index.ts";
import { ConnectionBody, ConnectionQuery } from "./schemas/api.ts";
import type { UserAccess } from "./types/access.ts";
import type { AccountView, ConnectionsView, ConnectionView, IntegrationView } from "./types/connections.ts";
import type { Env } from "./types/env.ts";
import type { Connection, Integration, Scope } from "./types/integration.ts";

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

/** The user's own accounts that have added Feanor to `integration`. */
async function accountsOf(env: Env, access: UserAccess, integration: Integration): Promise<Connection[]> {
	if (!integration.scopes) return [];
	const found = await Promise.all(access.accounts.map((account) => findConnection(env.DB, { integration: integration.name, account })));
	return found.filter((c) => c !== null);
}

/** An account with its name and scopes. One that can't be read says so, so the others still show. */
async function accountView(env: Env, integration: Integration, connection: Connection, ctx?: ExecutionContext): Promise<AccountView> {
	const { account } = connection;
	const failed = (what: string) => (e: unknown) => {
		log(env, ctx, { level: "error", source: "console", kind: "error", outcome: "failed", integration: integration.name, account, message: `Couldn't read ${integration.displayName}'s ${what}`, data: errorData(`integration ${what}`, e) });
		return null;
	};
	const [name, scopes] = await Promise.all([
		integration.accountName?.(env, connection).catch(failed("account")) ?? null,
		integration.scopes?.(env, connection).catch(failed("scopes")) ?? null,
	]);
	return { account, name, scopes: scopes ?? [], error: scopes ? null : `Couldn't read what ${integration.displayName} can connect.` };
}

export async function listIntegrations(env: Env, access: UserAccess, ctx?: ExecutionContext): Promise<Response> {
	const views = [...integrations(env).values()].map(async (i): Promise<IntegrationView> => ({
		name: i.name,
		displayName: i.displayName,
		recommended: i.recommended === true,
		can: i.can,
		connectable: i.scopes !== undefined,
		install: i.connect ? `/install/${i.name}` : null,
		identify: i.identify ? `/console/auth/${i.name}` : null,
		scopeNames: i.scopeNames ?? null,
		accounts: await Promise.all((await accountsOf(env, access, i)).map((c) => accountView(env, i, c, ctx))),
	}));
	return json({ integrations: await Promise.all(views) });
}

/** What `repo` is connected to, as the user may see it. */
async function connectionsOf(env: Env, access: UserAccess, repo: string): Promise<Pick<ConnectionsView, "connections" | "others">> {
	const connections: ConnectionView[] = [];
	const others: Record<string, number> = {};
	for (const i of integrations(env).values()) {
		if (!i.scopes) continue;
		const mine = await accountsOf(env, access, i);
		for (const c of mine)
			for (const r of await routesOf(access, env.DB, c, repo))
				connections.push({ integration: i.name, account: c.account, scope: r.scope, input: r.input, outputEvents: r.output_events.split(",").filter(Boolean) });
		const count = await otherAccountRoutes(access, env.DB, i.name, mine.map((c) => c.account), repo);
		if (count) others[i.name] = count;
	}
	return { connections, others };
}

export const readConnections = async (env: Env, access: UserAccess, repo: string, manage: boolean): Promise<Response> =>
	json({ manage, ...(await connectionsOf(env, access, repo)) } satisfies ConnectionsView);

/** A scope, or one inside it, by its ID. */
const findScope = (scopes: Scope[], id: string): Scope | undefined => scopes.find((s) => s.id === id) ?? scopes.flatMap((s) => s.children).find((s) => s.id === id);

/** Connects a scope to `repo`. `replaces` is the scope a changed connection had. `repo` is lowercase. */
async function connect(env: Env, access: UserAccess, repo: string, body: unknown): Promise<Response> {
	const b = parseBody(ConnectionBody, body, "request body");
	const integration = integrations(env).get(b.integration);
	if (!integration?.scopes) throw new StatusError(400, "Unknown integration.");
	const connection = (await accountsOf(env, access, integration)).find((c) => c.account === b.account);
	if (!connection) throw new StatusError(409, `Connect ${integration.displayName} first.`);
	if (!findScope(await integration.scopes(env, connection), b.scope)) throw new StatusError(400, "Unknown scope.");
	const linkedTo = await repoForScope(access, env.DB, connection, [b.scope]);
	const moves = linkedTo !== null && linkedTo.toLowerCase() !== repo;
	// One repository per scope: moving a connection needs the user's say-so.
	if (moves && b.confirm !== true) return json({ error: `This is connected to ${linkedTo}. Move it from ${linkedTo} to ${repo}?`, linkedTo }, 409);
	await saveRoute(access, env.DB, connection, b.scope, repo);
	if (b.replaces && b.replaces !== b.scope) await deleteRoutes(access, env.DB, connection, repo, b.replaces);
	return json({ ...(await connectionsOf(env, access, repo)), moved: moves ? linkedTo : null });
}

/** Disconnects one scope, or everything the user's accounts connected. Tasks already started keep running, and talk in the console. */
async function disconnect(env: Env, access: UserAccess, repo: string, query: URLSearchParams): Promise<Response> {
	const q = parseBody(ConnectionQuery, Object.fromEntries(query), "query");
	let deleted = 0;
	for (const i of integrations(env).values()) {
		if (q.integration && q.integration !== i.name) continue;
		for (const c of await accountsOf(env, access, i)) if (!q.account || q.account === c.account) deleted += await deleteRoutes(access, env.DB, c, repo, q.scope ?? null);
	}
	if (q.scope && !deleted) throw new StatusError(404, "This connection is already gone.");
	return json({ deleted, others: (await connectionsOf(env, access, repo)).others });
}

/** A change to `repo`'s connections, by someone who may manage it; null for any other method. */
export async function changeConnections(request: Request, env: Env, access: UserAccess, repo: string): Promise<Response | null> {
	if (request.method === "PUT") return connect(env, access, repo, await request.json().catch(() => undefined));
	if (request.method === "DELETE") return disconnect(env, access, repo, new URL(request.url).searchParams);
	return null;
}
