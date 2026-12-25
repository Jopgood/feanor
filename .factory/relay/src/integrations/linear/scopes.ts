// What a Linear workspace can route: its teams and their projects, read with its app token.
import { parse } from "../../../../runner/schemas/parse.ts";
import { Teams } from "../../schemas/linear.ts";
import type { Env } from "../../types/env.ts";
import type { Connection, Scope } from "../../types/integration.ts";
import { gql } from "./client.ts";
import { agentConfig } from "./config.ts";

/** A route's scope: `<team>/<project>`, or `<team>` for the whole team. */
export const scopeId = (team: string, project?: string | null): string => (project ? `${team}/${project}` : team);

export async function scopes(env: Env, connection: Connection): Promise<Scope[]> {
	const cfg = await agentConfig(env, connection.account);
	if (!cfg) return [];
	const d = parse(Teams, await gql(cfg.appToken, "{ teams { nodes { id name key projects { nodes { id name } } } } }"), "Linear teams");
	return d.teams.nodes.map((t) => ({
		id: scopeId(t.id),
		name: t.name,
		key: t.key,
		children: t.projects.nodes.map((p) => ({ id: scopeId(t.id, p.id), name: p.name, children: [] })),
	}));
}
