// Add a project (the relay's projects.ts, specs/add-a-project.md): the installations and their
// repositories, one repository's step states, the Linear teams, and the step actions. These never
// poll or refetch on focus (add-a-project behavior 6); each action invalidates the repository's
// state, the project list and `/api/repos` (specs/data-access-layer.md, behavior 12).
import { mutationOptions, type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type { PublicKey as SealKey, SealedSecret } from "@/lib/seal";
import { ApiFailure, get, Ok, projectApi, send } from "./client.ts";
import { keys } from "./keys.ts";

/** Loaded on each visit and by Check again, never on a timer or on focus. */
const ONCE = { refetchOnWindowFocus: false, retry: false } as const;

/** A step that failed to load; the other steps still render. */
const StepFailure = z.looseObject({ error: z.string() });
const step = <T extends z.ZodType>(schema: T) => z.union([schema, StepFailure]);
export type Step<T> = T | { error: string };

export const failed = <T,>(s: Step<T>): s is { error: string } => typeof s === "object" && s !== null && "error" in s;

/** A repository in the Add a project list. */
export const ProjectRepo = z.looseObject({ repo: z.string(), installationId: z.number(), admin: z.boolean(), linked: z.boolean() });
export type ProjectRepo = z.infer<typeof ProjectRepo>;

/** `GET /api/projects`: the user's installations and their repositories. */
export const ProjectList = z.looseObject({
	installations: z.array(z.looseObject({ id: z.number(), account: z.string().nullable(), settingsUrl: z.string() })),
	repos: z.array(ProjectRepo),
	/** The App's "install on more repositories" page, when the relay knows the App's slug. */
	installUrl: z.string().nullable(),
});
export type ProjectList = z.infer<typeof ProjectList>;

/** What the installation lacks, as labels like "Issues (write)". */
export const PermissionGaps = z.looseObject({
	missing: z.array(z.string()),
	optional: z.array(z.string()),
	events: z.array(z.string()),
	secrets: z.looseObject({ read: z.boolean(), write: z.boolean() }),
	settingsUrl: z.string(),
});
export type PermissionGaps = z.infer<typeof PermissionGaps>;

export const SetupFile = z.looseObject({
	path: z.string(),
	exists: z.boolean(),
	/** The default branch's version, shown read-only. */
	content: z.string().nullable(),
	/** The template's version, beside an existing file. */
	template: z.string().nullable(),
});
export type SetupFile = z.infer<typeof SetupFile>;

export const SetupPullRequest = z.looseObject({
	number: z.number(),
	title: z.string(),
	url: z.string(),
	branch: z.string(),
	mergeableState: z.string(),
	files: z.array(z.looseObject({ path: z.string(), status: z.string(), content: z.string().nullable() })),
	/** Why the merge is blocked; empty when it can merge. */
	blockers: z.array(z.string()),
});
export type SetupPullRequest = z.infer<typeof SetupPullRequest>;

export const SetupState = z.looseObject({ done: z.boolean(), defaultBranch: z.string(), files: z.array(SetupFile), pr: SetupPullRequest.nullable() });
export type SetupState = z.infer<typeof SetupState>;

export const SecretState = z.looseObject({ readable: z.boolean(), writable: z.boolean(), present: z.array(z.string()), done: z.boolean() });
export type SecretState = z.infer<typeof SecretState>;

/** A Linear link: a team, or one project in it (`project` is "" for the whole team). */
export const Link = z.looseObject({ team: z.string(), project: z.string() });
export type Link = z.infer<typeof Link>;

/** `GET /api/projects/:owner/:repo`: every step's state, from live data. */
export const ProjectState = z.looseObject({
	repo: z.string(),
	installationId: z.number(),
	permissions: step(PermissionGaps),
	linear: z.looseObject({ org: z.string().nullable() }),
	links: z.array(Link),
	otherOrgLinks: z.number(),
	setup: step(SetupState),
	secret: step(SecretState),
});
export type ProjectState = z.infer<typeof ProjectState>;

/** `GET /api/linear/teams`: the console session's Linear workspace. */
export const LinearTeams = z.looseObject({
	org: z.string().nullable(),
	installed: z.boolean(),
	teams: z.array(
		z.looseObject({ id: z.string(), name: z.string(), key: z.string(), projects: z.array(z.looseObject({ id: z.string(), name: z.string() })) }),
	),
});
export type LinearTeams = z.infer<typeof LinearTeams>;

/** `GET /api/projects/:owner/:repo/secret-key`: the repository's Actions public key, for `seal.ts`. */
export const PublicKey = z.looseObject({ key: z.string(), key_id: z.string() }) satisfies z.ZodType<SealKey>;

export const projectListQuery = () =>
	queryOptions({ queryKey: keys.projects.list(), queryFn: ({ signal }) => get("/api/projects", ProjectList, signal), ...ONCE });

export const projectQuery = (repo: string) =>
	queryOptions({ queryKey: keys.projects.project(repo), queryFn: ({ signal }) => get(projectApi(repo), ProjectState, signal), ...ONCE });

export const linearTeamsQuery = () =>
	queryOptions({ queryKey: keys.linear.teams(), queryFn: ({ signal }) => get("/api/linear/teams", LinearTeams, signal), ...ONCE });

/** The repository's public key, read fresh for each secret it seals. */
export const secretKey = (repo: string) => get(projectApi(repo, "secret-key"), PublicKey);

/** What an Add a project action changes: the repository's state, the project list and the visible repositories. */
export const invalidateProject = (client: QueryClient, repo: string) =>
	Promise.all([keys.projects.project(repo), keys.projects.list(), keys.repos()].map((queryKey) => client.invalidateQueries({ queryKey, exact: true })));

const Saved = z.looseObject({ links: z.array(Link), moved: z.string().nullable() });
export type LinkSave = { team: string; project?: string; confirm?: boolean };

/**
 * Links the repository to a Linear team or project. A team or project linked to another repository
 * comes back as `{ linkedTo }` (null once saved), and is only moved when called again with `confirm`.
 */
export const saveLinkMutation = (client: QueryClient, repo: string) =>
	mutationOptions({
		mutationFn: async (link: LinkSave): Promise<{ linkedTo: null; saved: z.infer<typeof Saved> } | { linkedTo: string }> => {
			try {
				return { linkedTo: null, saved: await send("PUT", projectApi(repo, "link"), Saved, link) };
			} catch (e) {
				const linkedTo = e instanceof ApiFailure && e.status === 409 ? e.body?.linkedTo : undefined;
				if (typeof linkedTo === "string") return { linkedTo };
				throw e;
			}
		},
		onSuccess: () => invalidateProject(client, repo),
	});

const Removed = z.looseObject({ deleted: z.number(), otherOrgLinks: z.number() });

/** Remove a project: deletes its links in the session's Linear workspace. */
export const removeLinksMutation = (client: QueryClient, repo: string) =>
	mutationOptions({ mutationFn: () => send("DELETE", projectApi(repo, "link"), Removed), onSuccess: () => invalidateProject(client, repo) });

const Opened = z.looseObject({ pr: z.looseObject({ url: z.string(), number: z.number() }).nullable() });

export const openSetupPrMutation = (client: QueryClient, repo: string) =>
	mutationOptions({ mutationFn: () => send("POST", projectApi(repo, "setup-pr"), Opened), onSuccess: () => invalidateProject(client, repo) });

const Merged = z.looseObject({ merged: z.literal(true), sha: z.string().nullable() });

export const mergeSetupPrMutation = (client: QueryClient, repo: string) =>
	mutationOptions({
		mutationFn: (number: number) => send("POST", projectApi(repo, "setup-pr", "merge"), Merged, { number }),
		onSuccess: () => invalidateProject(client, repo),
	});

const SecretSaved = Ok.extend({ name: z.string() });

/** Sends a secret sealed by `seal.ts`: the type allows only its three fields, none of them plain. */
export const putSecretMutation = (client: QueryClient, repo: string) =>
	mutationOptions({
		mutationFn: (sealed: SealedSecret) =>
			send("PUT", projectApi(repo, "secret"), SecretSaved, { name: sealed.name, encrypted_value: sealed.encrypted_value, key_id: sealed.key_id }),
		onSuccess: () => invalidateProject(client, repo),
	});

export const useSaveLink = (repo: string) => useMutation(saveLinkMutation(useQueryClient(), repo));
export const useRemoveLinks = (repo: string) => useMutation(removeLinksMutation(useQueryClient(), repo));
export const useOpenSetupPr = (repo: string) => useMutation(openSetupPrMutation(useQueryClient(), repo));
export const useMergeSetupPr = (repo: string) => useMutation(mergeSetupPrMutation(useQueryClient(), repo));
export const usePutSecret = (repo: string) => useMutation(putSecretMutation(useQueryClient(), repo));
