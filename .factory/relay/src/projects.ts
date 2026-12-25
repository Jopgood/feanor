// Add a project (specs/add-a-project.md): the `/api/projects/*` routes, called from api.ts after
// the console session check, with the request's `user` access. Every route on one repository needs
// it in the access's repositories and then asks `canManage`, and a repository the user can't see or
// manage is a 404, so whether it exists doesn't leak.
//
//   GET    /api/projects                              the user's installations and their repositories
//   GET    /api/projects/:owner/:repo                 the state of every step
//   PUT    /api/projects/:owner/:repo/link            {team, project?, confirm?}
//   DELETE /api/projects/:owner/:repo/link            every link in the session's Linear workspace
//   POST   /api/projects/:owner/:repo/setup-pr        opens the setup pull request
//   POST   /api/projects/:owner/:repo/setup-pr/merge  {number}
//   GET    /api/projects/:owner/:repo/secret-key      {key, key_id}
//   PUT    /api/projects/:owner/:repo/secret          {name, encrypted_value, key_id}: sealed in the browser
//   GET    /api/linear/teams                          the session workspace's teams and projects
//
// The secret's body is never logged and nothing about it is stored.
import { parse } from "../../runner/schemas/parse.ts";
import { BodyError, parseBody } from "./body.ts";
import { decrypt } from "./crypto.ts";
import { canSee } from "./data/access.ts";
import { withInstalledRepo } from "./data/user-access.ts";
import { installationId } from "./data/installations.ts";
import { deleteRoutes, findConnection, otherAccountRoutes, repoForScope, routedRepos, routesOf, saveRoute } from "./data/connections.ts";
import { errorText, signInAgain, StatusError } from "./errors.ts";
import { errorData, log } from "./log.ts";
import { installationInfo, installationSettingsUrl, permissionGaps } from "./github-app.ts";
import { integrations } from "./integrations/index.ts";
import { LinkBody, MergeBody, SECRET_NAMES, SecretBody } from "./schemas/api.ts";
import type { ConsoleSession } from "./schemas/cookies.ts";
import {
	ErrorBody,
	RepoPermissions,
	SecretsList,
	SecretsPublicKey,
	UserInstallationList,
	UserInstallationRepos,
} from "./schemas/github.ts";
import { mergeSetupPr, openTemplatePr, setupPrState } from "./setup-pr.ts";
import type { UserAccess } from "./types/access.ts";
import type { Env } from "./types/env.ts";
import type { ConnectionKey, Scope } from "./types/integration.ts";
import type { PermissionGaps } from "./types/permissions.ts";
import type { ProjectDeps, ProjectInstallation, ProjectRepo, ProjectState, Step } from "./types/projects.ts";

export const MANAGE_TTL_MS = 60_000;
const GH = { Accept: "application/vnd.github+json", "User-Agent": "feanor-console" };
const REPO = /^[\w.-]+\/[\w.-]+$/;

const json = (data: unknown, status = 200) =>
	new Response(JSON.stringify(data), {
		status,
		headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
	});
const notFound = () => new StatusError(404, "Not found.");

/**
 * A GET to the GitHub API with `token`, checked with `schema`; a failure is a StatusError with GitHub's
 * message. With the user's own token (`user`), a 401 means the sign-in expired: answer 401 to sign in again.
 */
async function ghGet<S extends Parameters<typeof parse>[0]>(deps: ProjectDeps, token: string, path: string, schema: S, user = false) {
	const r = await deps.fetch(`https://api.github.com${path}`, { headers: { ...GH, Authorization: `Bearer ${token}` } });
	if (user && r.status === 401) throw signInAgain();
	if (!r.ok) throw await ghError(r);
	return parse(schema, await r.json(), `GitHub ${path.split("?")[0]}`);
}

/** GitHub's message for a failed call, never the request. */
async function ghError(r: Response): Promise<StatusError> {
	const detail = await r.text().catch(() => "");
	let msg: unknown = detail;
	try {
		msg = ErrorBody.parse(JSON.parse(detail)).message ?? detail;
	} catch {}
	return new StatusError(502, `GitHub ${r.status}: ${String(msg).slice(0, 200)}`);
}

// ---------- who may manage a repository (behavior 2) ----------

const manage = new Map<string, { at: number; installationId: number | null }>(); // `${user}:${repo}`
export const clearManageCache = (): void => manage.clear();

const userToken = (env: Env, user: Pick<ConsoleSession, "tok">) => decrypt(env.TOKEN_ENCRYPTION_KEY, user.tok);

/**
 * The repository's installation when the user may add or remove it: the user can reach that
 * installation (`GET /user/installations`) and has admin on the repository. Otherwise a 404.
 * Cached per user and repository for 60 seconds, like `visibleRepos`.
 */
export async function canManage(
	env: Env,
	access: UserAccess,
	user: Pick<ConsoleSession, "id" | "tok">,
	repo: string,
	deps: ProjectDeps,
	now: number = Date.now(),
): Promise<{ repo: string; installationId: number }> {
	const want = repo.toLowerCase();
	if (!REPO.test(want)) throw notFound();
	const key = `${user.id}:${want}`;
	const hit = manage.get(key);
	let installationId = hit && now - hit.at < MANAGE_TTL_MS ? hit.installationId : undefined;
	if (installationId === undefined) {
		installationId = await checkManage(env, access, user, want, deps);
		manage.set(key, { at: now, installationId });
	}
	if (installationId === null) throw notFound();
	return { repo: want, installationId };
}

async function checkManage(env: Env, access: UserAccess, user: Pick<ConsoleSession, "tok">, repo: string, deps: ProjectDeps): Promise<number | null> {
	const id = await installationId(access, env.DB, repo);
	if (id === null) return null;
	const row = { id };
	const token = await userToken(env, user);
	try {
		const mine = await ghGet(deps, token, "/user/installations?per_page=100", UserInstallationList, true);
		if (!mine.installations.some((i) => i.id === row.id)) return null;
		const r = await ghGet(deps, token, `/repos/${repo}`, RepoPermissions, true);
		return r.permissions?.admin ? row.id : null;
	} catch (e) {
		if (e instanceof StatusError && e.status === 401) throw e;
		log(env, deps.ctx, { level: "warn", source: "console", kind: "error", outcome: "failed", repo, message: `Couldn't check who can manage ${repo}`, data: errorData("canManage", e) });
		return null;
	}
}

// ---------- the repository list (behavior 3) ----------

async function listProjects(env: Env, session: ConsoleSession, access: UserAccess, deps: ProjectDeps) {
	const token = await userToken(env, session);
	const mine = await ghGet(deps, token, "/user/installations?per_page=100", UserInstallationList, true);
	const linked = new Set(await routedRepos(access, env.DB));
	const installations: ProjectInstallation[] = mine.installations.map((i) => ({
		id: i.id,
		account: i.account?.login ?? null,
		settingsUrl: installationSettingsUrl(i),
	}));
	const repos: ProjectRepo[] = (
		await Promise.all(
			mine.installations.map(async (i) => {
				const list = await ghGet(deps, token, `/user/installations/${i.id}/repositories?per_page=100`, UserInstallationRepos, true);
				return list.repositories.map((r) => ({
					repo: r.full_name,
					installationId: i.id,
					admin: r.permissions?.admin === true,
					linked: linked.has(r.full_name.toLowerCase()),
				}));
			}),
		)
	)
		.flat()
		.sort((a, b) => a.repo.localeCompare(b.repo));
	const slug = env.GITHUB_APP_SLUG;
	return {
		installations,
		repos,
		installUrl: slug ? `https://github.com/apps/${slug}/installations/new` : null,
	};
}

// ---------- the state of every step (behaviors 4–7) ----------

/** A step's value, or its error, so one failing step leaves the others (behavior 13). */
async function step<T>(name: string, load: () => Promise<T>, report: (name: string, e: unknown) => void): Promise<Step<T>> {
	try {
		return await load();
	} catch (e) {
		report(name, e);
		return { error: e instanceof StatusError ? e.message : `Couldn't load ${name}.` };
	}
}
const failed = <T,>(s: Step<T>): s is { error: string } => typeof s === "object" && s !== null && "error" in s;

async function projectState(env: Env, session: ConsoleSession, access: UserAccess, repo: string, installationId: number, origin: string, deps: ProjectDeps): Promise<ProjectState> {
	const report = (name: string, e: unknown) =>
		log(env, deps.ctx, { level: "warn", source: "console", kind: "error", outcome: "failed", repo, message: `Couldn't load ${name} for ${repo}`, data: errorData("project state", e) });
	const permissions = await step("the permissions", async () =>
		permissionGaps(await installationInfo(env, installationId, deps.fetch, deps.jwt)),
	report);
	const [setup, secret, links, others] = await Promise.all([
		step("the setup pull request", () => setupPrState(env, access, repo, origin, deps.auth), report),
		step("the secret", () => secretState(env, access, repo, permissions, deps), report),
		session.org ? linksOf(env, access, session.org, repo) : Promise.resolve([]),
		otherAccountRoutes(access, env.DB, LINKED, session.org, repo),
	]);
	return {
		repo,
		installationId,
		permissions,
		linear: { org: session.org ?? null },
		links,
		otherOrgLinks: others,
		setup,
		secret,
	};
}

/** Whether either Claude secret exists. Without Secrets read the Worker can't tell. */
async function secretState(env: Env, access: UserAccess, repo: string, permissions: Step<PermissionGaps>, deps: ProjectDeps) {
	const secrets = failed(permissions) ? { read: false, write: false } : permissions.secrets;
	if (!secrets.read) return { readable: false, writable: false, present: [], done: false };
	const { token } = await deps.auth(env, access, repo);
	const list = await ghGet(deps, token, `/repos/${repo}/actions/secrets?per_page=100`, SecretsList);
	const names: readonly string[] = SECRET_NAMES;
	const present = list.secrets.map((s) => s.name).filter((n) => names.includes(n));
	return { readable: true, writable: secrets.write, present, done: present.length > 0 };
}

// ---------- link and unlink (behaviors 5 and 11) ----------

/**
 * The integration these routes link, by its team and project. They name one until the Integrations
 * page replaces them (specs/integrations.md, step 3).
 */
const LINKED = "linear";
const account = (org: string): ConnectionKey => ({ integration: LINKED, account: org });

/** `repo`'s routes from workspace `org`, as these routes show them: a scope is `<team>` or `<team>/<project>`. */
async function linksOf(env: Env, access: UserAccess, org: string, repo: string): Promise<{ team: string; project: string }[]> {
	return (await routesOf(access, env.DB, account(org), repo)).map(({ scope }) => {
		const [team = "", project = ""] = scope.split("/");
		return { team, project };
	});
}

/** What workspace `org` can route, or null when it hasn't added Feanor. */
async function scopesOf(env: Env, org: string): Promise<Scope[] | null> {
	const connection = await findConnection(env.DB, account(org));
	return connection && ((await integrations(env).get(LINKED)?.scopes?.(env, connection)) ?? null);
}

async function link(env: Env, session: ConsoleSession, access: UserAccess, repo: string, body: unknown): Promise<Response> {
	const b = parseBody(LinkBody, body, "request body");
	const org = session.org;
	if (!org) throw new StatusError(409, "Connect Linear first.");
	const teams = await scopesOf(env, org);
	if (!teams) throw new StatusError(409, "Add Feanor to this Linear workspace first.");
	const project = b.project ?? "";
	const team = teams.find((t) => t.id === b.team);
	const scope = project ? team?.children.find((c) => c.id === `${b.team}/${project}`) : team;
	if (!scope) throw new StatusError(400, "Unknown team or project.");
	const linkedTo = await repoForScope(access, env.DB, account(org), [scope.id]);
	const moves = linkedTo !== null && linkedTo.toLowerCase() !== repo;
	// One repository per team or project: moving a link needs the user's say-so.
	if (moves && b.confirm !== true) return json({ error: `This is linked to ${linkedTo}. Move the link from ${linkedTo} to ${repo}?`, linkedTo }, 409);
	await saveRoute(access, env.DB, account(org), scope.id, repo);
	return json({ links: await linksOf(env, access, org, repo), moved: moves ? linkedTo : null });
}

async function unlink(env: Env, session: ConsoleSession, access: UserAccess, repo: string): Promise<Response> {
	const org = session.org;
	if (!org) throw new StatusError(409, "Connect Linear first.");
	const deleted = await deleteRoutes(access, env.DB, account(org), repo);
	return json({ deleted, otherOrgLinks: await otherAccountRoutes(access, env.DB, LINKED, org, repo) });
}

// ---------- the Claude secret (behavior 7) ----------

async function secretKey(env: Env, access: UserAccess, repo: string, deps: ProjectDeps): Promise<Response> {
	const { token } = await deps.auth(env, access, repo);
	const k = await ghGet(deps, token, `/repos/${repo}/actions/secrets/public-key`, SecretsPublicKey);
	return json({ key: k.key, key_id: k.key_id });
}

/** Forwards the sealed value to GitHub as it came. Nothing here logs the body or writes it anywhere. */
async function setSecret(env: Env, access: UserAccess, repo: string, body: unknown, deps: ProjectDeps): Promise<Response> {
	const b = parseBody(SecretBody, body, "request body");
	const { token } = await deps.auth(env, access, repo);
	const r = await deps.fetch(`https://api.github.com/repos/${repo}/actions/secrets/${b.name}`, {
		method: "PUT",
		headers: { ...GH, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({ encrypted_value: b.encrypted_value, key_id: b.key_id }),
	});
	if (!r.ok) throw await ghError(r);
	return json({ ok: true, name: b.name });
}

// ---------- Linear teams ----------

async function linearTeams(env: Env, session: ConsoleSession, ctx: ExecutionContext | undefined): Promise<Response> {
	if (!session.org) return json({ org: null, installed: false, teams: [] });
	const teams = await scopesOf(env, session.org).catch((e: unknown) => {
		log(env, ctx, { level: "error", source: "console", kind: "error", outcome: "failed", integration: "linear", account: session.org, message: "Couldn't read the Linear teams", data: errorData("linear teams", e) });
		throw new StatusError(502, "Couldn't read the Linear teams.");
	});
	return json({
		org: session.org,
		installed: teams !== null,
		teams: (teams ?? []).map((t) => ({ id: t.id, name: t.name, key: t.key, projects: t.children.map((p) => ({ id: p.id.slice(t.id.length + 1), name: p.name })) })),
	});
}

// ---------- routes ----------

/** The request's JSON body, or undefined (which every body schema refuses with a 400). */
const bodyOf = (request: Request): Promise<unknown> => request.json().catch(() => undefined);

/** The changes a project takes, by method and route, and the action each is logged as. */
const PROJECT_ACTIONS: Record<string, string> = {
	"PUT link": "project link",
	"DELETE link": "project unlink",
	"POST setup-pr": "project setup-pr",
	"POST setup-pr/merge": "project setup-pr merge",
	"PUT secret": "project secret",
};

export async function handleProjects(request: Request, env: Env, session: ConsoleSession, access: UserAccess, parts: string[], deps: ProjectDeps): Promise<Response> {
	const url = new URL(request.url);
	const method = request.method;
	if (method !== "GET" && method !== "HEAD") {
		// SameSite=Lax already keeps the cookie off cross-site writes; check the origin as well.
		const origin = request.headers.get("origin");
		if (origin && origin !== url.origin) throw new StatusError(403, "Bad origin.");
	}
	if (parts[0] === "linear") {
		if (method === "GET") return linearTeams(env, session, deps.ctx);
		throw notFound();
	}
	if (parts.length === 1) {
		if (method === "GET") return json(await listProjects(env, session, access, deps));
		throw notFound();
	}
	if (parts.length < 3) throw notFound();
	const named = `${parts[1]}/${parts[2]}`;
	if (!REPO.test(named)) throw notFound();
	// A repository the App was just installed on isn't in the cached list yet: check it once more.
	const seen = await withInstalledRepo(env, session, access, named, deps.fetch, Date.now(), deps.ctx);
	if (!canSee(seen, named)) throw notFound();
	const { repo, installationId } = await canManage(env, seen, session, named, deps);
	const rest = parts.slice(3).join("/");

	if (method === "GET" && rest === "") return json(await projectState(env, session, seen, repo, installationId, url.origin, deps));
	if (method === "GET" && rest === "secret-key") return secretKey(env, seen, repo, deps);
	if (method === "GET") throw notFound();
	// A change to the project: each is a console action, with its outcome. The secret's value is never logged.
	const action = PROJECT_ACTIONS[`${method} ${rest}`];
	if (!action) throw notFound();
	try {
		const r = await changeProject(request, env, session, seen, repo, rest, deps);
		log(env, deps.ctx, { level: "info", source: "console", kind: "console.action", outcome: "ok", repo, message: `Console ${action} on ${repo}`, data: { action, status: r.status } });
		return r;
	} catch (e) {
		const status = e instanceof StatusError ? e.status : e instanceof BodyError ? 400 : 500;
		const refused = status < 500;
		log(env, deps.ctx, {
			level: refused ? "info" : "error", source: "console", kind: "console.action", outcome: refused ? "blocked" : "failed", repo,
			message: refused ? `Console ${action} on ${repo} was refused` : `Console ${action} on ${repo} failed`,
			data: { action, status },
		});
		throw e;
	}
}

async function changeProject(request: Request, env: Env, session: ConsoleSession, access: UserAccess, repo: string, rest: string, deps: ProjectDeps): Promise<Response> {
	const url = new URL(request.url);
	const method = request.method;
	if (method === "PUT" && rest === "link") return link(env, session, access, repo, await bodyOf(request));
	if (method === "DELETE" && rest === "link") return unlink(env, session, access, repo);
	if (method === "POST" && rest === "setup-pr") {
		try {
			return json({ pr: await openTemplatePr(env, access, repo, url.origin, deps.auth) });
		} catch (e) {
			log(env, deps.ctx, { level: "error", source: "console", kind: "error", outcome: "failed", repo, message: `Couldn't open the setup pull request on ${repo}`, data: errorData("setup pr", e) });
			throw new StatusError(502, `Couldn't open the setup pull request: ${errorText(e)}`);
		}
	}
	if (method === "POST" && rest === "setup-pr/merge") {
		const b = parseBody(MergeBody, await bodyOf(request), "request body");
		try {
			return json(await mergeSetupPr(env, access, repo, b.number, deps.auth));
		} catch (e) {
			// 400 and 409 are the step's own errors (not a setup PR, blocked, or refused by GitHub).
			if (e instanceof StatusError && (e.status === 400 || e.status === 409)) throw e;
			log(env, deps.ctx, { level: "error", source: "console", kind: "error", outcome: "failed", repo, message: `Couldn't merge the setup pull request on ${repo}`, data: errorData("setup pr merge", e) });
			throw new StatusError(502, e instanceof StatusError ? e.message : "Couldn't merge the pull request.");
		}
	}
	if (method === "PUT" && rest === "secret") return setSecret(env, access, repo, await bodyOf(request), deps);
	throw notFound();
}
