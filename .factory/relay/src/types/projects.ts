// What the Add a project routes (projects.ts, setup-pr.ts) send back, and their injectable parts.
import type { AuthFn } from "./config.ts";
import type { Env } from "./env.ts";
import type { FetchFn } from "./fetch.ts";
import type { PermissionGaps } from "./permissions.ts";

/** GitHub access the routes use, injectable for tests. */
export interface ProjectDeps {
	fetch: FetchFn;
	/** An installation token for a repository. */
	auth: AuthFn;
	/** A JWT for the App itself. */
	jwt: (env: Env) => Promise<string>;
	/** The request's context, for activity rows; tests may leave it out. */
	ctx?: ExecutionContext | undefined;
}

/** One setup file on the default branch: kept as is when it exists, else added by the pull request. */
export interface SetupFile {
	path: string;
	exists: boolean;
	/** The default branch's version, shown read-only, when it exists. */
	content: string | null;
	/** The template's version, beside an existing file. */
	template: string | null;
}

/** The open `feanor/setup-*` pull request. */
export interface SetupPullRequest {
	number: number;
	title: string;
	url: string;
	branch: string;
	mergeableState: string;
	files: { path: string; status: string; content: string | null }[];
	/** Why the merge is blocked; empty when it can merge. */
	blockers: string[];
}

export interface SetupState {
	done: boolean;
	defaultBranch: string;
	files: SetupFile[];
	pr: SetupPullRequest | null;
}

/** A step that failed to load: the others still render (behavior 13). */
export type Step<T> = T | { error: string };

export interface ProjectState {
	repo: string;
	installationId: number;
	permissions: Step<PermissionGaps>;
	linear: { org: string | null };
	links: { team: string; project: string }[];
	/** How many links to this repository live in other Linear workspaces. */
	otherOrgLinks: number;
	setup: Step<SetupState>;
	secret: Step<{ readable: boolean; writable: boolean; present: string[]; done: boolean }>;
}

/** A repository in the Add a project list. */
export interface ProjectRepo {
	repo: string;
	installationId: number;
	admin: boolean;
	linked: boolean;
}

export interface ProjectInstallation {
	id: number;
	account: string | null;
	settingsUrl: string;
}
