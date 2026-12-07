// What config.ts hands the routes.
import type { Env } from "./env.ts";

/** A Linear workspace's agent config: its app token and who the app is. */
export interface AgentConfig {
	name: string;
	names: string[];
	appUserId: string | undefined;
	appToken: string;
	webhookSecret: string | undefined;
}

/** A repository and an installation token for it. */
export interface GitHubAuth {
	repo: string;
	token: string;
}

/** `githubAuth`, injectable for tests. */
export type AuthFn = (env: Env, repo: string) => Promise<GitHubAuth>;
