// What config.ts hands the routes.
import type { Access } from "./access.ts";
import type { Env } from "./env.ts";

/** A repository and an installation token for it. */
export interface GitHubAuth {
	repo: string;
	token: string;
}

/** `githubAuth`, injectable for tests: a token for `repo`, when `access` can see it. */
export type AuthFn = (env: Env, access: Access, repo: string) => Promise<GitHubAuth>;
