// A Linear workspace's teams and their projects, read with its app token.
import { parse } from "../../runner/schemas/parse.ts";
import { agentConfig } from "./config.ts";
import { gql } from "./linear-agent.ts";
import { Teams } from "./schemas/linear.ts";
import type { Team } from "./schemas/linear.ts";
import type { Env } from "./types/env.ts";

/** The teams of `org`, or null when it hasn't installed the Linear app. */
export async function teamsOf(env: Env, org: string): Promise<Team[] | null> {
	const cfg = await agentConfig(env, org);
	if (!cfg) return null;
	const d = parse(Teams, await gql(cfg.appToken, "{ teams { nodes { id name key projects { nodes { id name } } } } }"), "Linear teams");
	return d.teams.nodes;
}
