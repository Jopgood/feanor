// Console access: "Sign in with GitHub" for the hosted console, and which repositories a
// signed-in user may see (specs/console-all-repositories.md).
//
//   GET /console/auth/start?next=/path   → GitHub's user authorization (the App's)
//   GET /console/auth/callback           → exchanges the code, sets the console cookie
//   GET /console/auth/signout            → clears it, then shows /console/auth/signedout
//   GET /console/auth/linear             → Connect Linear: a Linear user OAuth (read scope)
//   GET /console/auth/linear/callback    → stores that user's Linear workspace in the console cookie
//
// The cookie is signed and holds the GitHub login, user id and
// the user's OAuth token, encrypted. `visibleRepos` is the one function that decides access.
import { createHmac, timingSafeEqual } from "node:crypto";
import { parse, SchemaError } from "../../runner/schemas/parse.ts";
import { exchangeCode } from "./config.ts";
import { decrypt, encrypt } from "./crypto.ts";
import { all, first } from "./db.ts";
import { StatusError } from "./errors.ts";
import { errorData, log } from "./log.ts";
import { safeNext } from "./github-install.ts";
import { gql } from "./linear-agent.ts";
import { ConsoleSession } from "./schemas/cookies.ts";
import { AnyRow, RepoRow } from "./schemas/d1.ts";
import { OAuthToken, RepoPermissions, User } from "./schemas/github.ts";
import { Organization } from "./schemas/linear.ts";
import type { Env } from "./types/env.ts";
import type { FetchFn } from "./types/fetch.ts";

const COOKIE = "feanor_console";
const STATE = "feanor_console_state";
const LINEAR_STATE = "feanor_linear_state";
const MAX_AGE = 60 * 60 * 24 * 7;
export const VISIBLE_TTL_MS = 60_000;
const GH = { Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" };

const sign = (env: Env, payload: string) => createHmac("sha256", env.TOKEN_ENCRYPTION_KEY ?? "").update(payload).digest("base64url");

/** A signed Set-Cookie value for `session`, expiring with it. */
function signedCookie(env: Env, session: ConsoleSession, now: number): string {
	const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
	const maxAge = Math.max(0, Math.floor((session.exp - now) / 1000));
	return `${COOKIE}=${payload}.${sign(env, payload)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

/**
 * A Set-Cookie value for a console session `{ login, id, token }`; the token is encrypted. The
 * session ends when the token does (`expiresIn`, seconds), or after a week if it doesn't expire:
 * a cookie that outlives its token signs the user in to a console that can't reach GitHub.
 */
export async function consoleCookie(
	env: Env,
	{ login, id, token, expiresIn }: { login: string; id: number; token: string; expiresIn?: number },
	now: number = Date.now(),
): Promise<string> {
	const age = expiresIn && expiresIn > 0 ? Math.min(MAX_AGE, expiresIn) : MAX_AGE;
	return signedCookie(env, { login, id, tok: await encrypt(env.TOKEN_ENCRYPTION_KEY, token), exp: now + age * 1000 }, now);
}

/** A 401 from GitHub on the user's own token: it expired or was revoked, so the console signs in again. */
export const signInAgain = () => new StatusError(401, "Your GitHub sign-in has expired. Sign in again.");

/** The same session with its Linear workspace set (Connect Linear, or the Linear app install). */
export const consoleCookieWithOrg = (env: Env, session: ConsoleSession, org: string, now: number = Date.now()): string =>
	signedCookie(env, { ...session, org }, now);

/** The verified session `{ login, id, tok, exp }` from a request's cookie, or null. */
export function readConsoleSession(env: Env, request: Request, now: number = Date.now()): ConsoleSession | null {
	const raw = new RegExp(`(?:^|; *)${COOKIE}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1];
	if (!raw || !env.TOKEN_ENCRYPTION_KEY) return null;
	const [payload, sig] = raw.split(".");
	const expected = Buffer.from(sign(env, payload ?? ""));
	const actual = Buffer.from(sig ?? "");
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
	try {
		// A payload that isn't JSON or doesn't match reads as signed out.
		const s = ConsoleSession.safeParse(JSON.parse(Buffer.from(payload ?? "", "base64url").toString()));
		return s.success && s.data.exp > now ? s.data : null;
	} catch {
		return null;
	}
}

// ---------- visible repositories ----------

const visible = new Map<number, { at: number; repos: string[] }>(); // user id → { at, repos }
export const clearVisibleCache = (): void => visible.clear();
/** Drops one user's cached repositories, after a link changes, so the switcher shows it at once. */
export const forgetVisible = (userId: number): void => {
	visible.delete(userId);
};

/**
 * The linked repositories the user can see: in `links`, with the GitHub App installed, and writable
 * with the user's own token. Cached per user for 60 seconds, so revoked access stops within a minute.
 */
export async function visibleRepos(
	env: Env,
	user: Pick<ConsoleSession, "id" | "tok">,
	fetchImpl: FetchFn = fetch,
	now: number = Date.now(),
	ctx?: ExecutionContext,
): Promise<string[]> {
	const hit = visible.get(user.id);
	if (hit && now - hit.at < VISIBLE_TTL_MS) return hit.repos;
	const results = await all(
		RepoRow,
		env.DB.prepare("SELECT DISTINCT l.repo AS repo FROM links l JOIN installations i ON lower(i.repo) = lower(l.repo) ORDER BY l.repo"),
		"linked repositories",
	);
	const token = await decrypt(env.TOKEN_ENCRYPTION_KEY, user.tok);
	const checked = await Promise.all(
		results.map(async ({ repo }) => {
			try {
				const r = await fetchImpl(`https://api.github.com/repos/${repo}`, {
					headers: { ...GH, Authorization: `Bearer ${token}` },
				});
				if (r.status === 401) throw signInAgain();
				if (!r.ok) return null;
				const d = parse(RepoPermissions, await r.json().catch(() => ({})), `GitHub repository ${repo}`);
				// Write access, not just read: a public repository is readable by every GitHub user,
				// and the console can reply, approve, retry and stop tasks with the App's token.
				const p = d.permissions ?? {};
				return p.push || p.maintain || p.admin ? repo : null;
			} catch (e) {
				if (e instanceof StatusError) throw e;
				if (e instanceof SchemaError)
					log(env, ctx, { level: "warn", source: "console", kind: "error", outcome: "failed", repo, message: `GitHub's answer for ${repo} didn't parse`, data: errorData("visible repos", e) });
				return null;
			}
		}),
	);
	const repos = checked.filter((r) => r !== null);
	visible.set(user.id, { at: now, repos });
	return repos;
}

// ---------- sign in ----------

// Only same-origin paths; the console's fallback is its front page.
const safeIn = (n: string | null) => (n && safeNext(n) === n ? n : "/");

const redirect = (to: string, ...cookies: string[]) => {
	const h = new Headers({ Location: to });
	for (const c of cookies) h.append("Set-Cookie", c);
	return new Response(null, { status: 302, headers: h });
};
const text = (body: string, status: number) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
const clear = (name: string, path: string) => `${name}=; HttpOnly; Secure; SameSite=Lax; Path=${path}; Max-Age=0`;

const signedOut = () =>
	new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Signed out · Feanor</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5">
<h1 style="font-size:1.25rem">You're signed out of the Feanor console</h1>
<p><a href="/console/auth/start?next=%2F">Sign in with GitHub</a></p>`,
		{ headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
	);

export async function handleConsoleAuth(request: Request, env: Env, fetchImpl: FetchFn = fetch, ctx?: ExecutionContext): Promise<Response> {
	const schemaError = (where: string) => (e: unknown) => {
		if (e instanceof SchemaError)
			log(env, ctx, { level: "warn", source: "console", kind: "error", outcome: "failed", message: "A GitHub sign-in answer didn't parse", data: errorData(where, e) });
	};
	const url = new URL(request.url);
	// Not back to "/": that signs in again at once, since GitHub skips the prompt for an authorized App.
	if (url.pathname === "/console/auth/signout") return redirect("/console/auth/signedout", clear(COOKIE, "/"));
	if (url.pathname === "/console/auth/signedout") return signedOut();
	if (url.pathname === "/console/auth/linear" || url.pathname === "/console/auth/linear/callback") return connectLinear(request, env, ctx);
	if (!env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET || !env.TOKEN_ENCRYPTION_KEY)
		return text("GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET and TOKEN_ENCRYPTION_KEY must be set.", 500);
	const redirectUri = `${url.origin}/console/auth/callback`;

	if (url.pathname === "/console/auth/start") {
		const state = crypto.randomUUID();
		const next = safeIn(url.searchParams.get("next"));
		const q = new URLSearchParams({ client_id: env.GITHUB_APP_CLIENT_ID, redirect_uri: redirectUri, state });
		return redirect(
			`https://github.com/login/oauth/authorize?${q}`,
			`${STATE}=${state}:${encodeURIComponent(next)}; HttpOnly; Secure; SameSite=Lax; Path=/console/auth; Max-Age=600`,
		);
	}

	if (url.pathname === "/console/auth/callback") {
		const raw = new RegExp(`(?:^|; *)${STATE}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1] ?? "";
		const at = raw.indexOf(":");
		const state = at < 0 ? "" : raw.slice(0, at);
		const code = url.searchParams.get("code");
		if (!code || !state || state !== url.searchParams.get("state")) return text("Bad sign-in request. Start again.", 400);
		const t = await fetchImpl("https://github.com/login/oauth/access_token", {
			method: "POST",
			headers: { ...GH, "Content-Type": "application/json" },
			body: JSON.stringify({ client_id: env.GITHUB_APP_CLIENT_ID, client_secret: env.GITHUB_APP_CLIENT_SECRET, code, redirect_uri: redirectUri }),
		}).then(async (r) => parse(OAuthToken, await r.json(), "GitHub OAuth token response")).catch((e: unknown): OAuthToken => {
			schemaError("oauth token")(e);
			return {}; // no access_token: the existing "rejected" answer
		});
		if (!t.access_token) return text("GitHub rejected the code. Start again.", 400);
		const me = await fetchImpl("https://api.github.com/user", {
			headers: { ...GH, Authorization: `Bearer ${t.access_token}` },
		}).then(async (r) => (r.ok ? parse(User, await r.json(), "GitHub user") : null)).catch((e: unknown) => {
			schemaError("github user")(e);
			return null;
		});
		if (!me?.login || !me.id) return text("Could not read your GitHub account.", 502);
		return redirect(
			safeIn(decodeURIComponent(raw.slice(at + 1))),
			await consoleCookie(env, { login: me.login, id: me.id, token: t.access_token, expiresIn: t.expires_in }),
			clear(STATE, "/console/auth"),
		);
	}
	return text("not found", 404);
}

// ---------- Connect Linear (specs/add-a-project.md, behavior 5) ----------

const ADD = "/#/add";
const page = (body: string, status = 200) =>
	new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Connect Linear · Feanor</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5">${body}`,
		{ status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
	);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Connect Linear: a Linear user OAuth with the read scope, only to learn which workspace the user is
 * in. That workspace must have added Feanor (`workspaces`); then it is stored in the console cookie.
 * The user's Linear token is used once and not kept.
 */
async function connectLinear(request: Request, env: Env, ctx: ExecutionContext | undefined): Promise<Response> {
	const url = new URL(request.url);
	const session = readConsoleSession(env, request);
	if (!session) return redirect(`/console/auth/start?next=${encodeURIComponent(ADD)}`);
	if (!env.LINEAR_CLIENT_ID || !env.LINEAR_CLIENT_SECRET) return text("LINEAR_CLIENT_ID and LINEAR_CLIENT_SECRET must be set.", 500);
	const redirectUri = `${url.origin}/console/auth/linear/callback`;

	if (url.pathname === "/console/auth/linear") {
		const state = crypto.randomUUID();
		const q = new URLSearchParams({ client_id: env.LINEAR_CLIENT_ID, redirect_uri: redirectUri, response_type: "code", scope: "read", actor: "user", state });
		return redirect(
			`https://linear.app/oauth/authorize?${q}`,
			`${LINEAR_STATE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/console/auth/linear; Max-Age=600`,
		);
	}

	const state = new RegExp(`(?:^|; *)${LINEAR_STATE}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1];
	const code = url.searchParams.get("code");
	if (!code || !state || state !== url.searchParams.get("state"))
		return page(`<p>Bad Connect Linear request. <a href="/console/auth/linear">Start again</a>.</p>`, 400);
	let org: { id: string; name?: string | undefined };
	try {
		const t = await exchangeCode(env, code, redirectUri);
		org = parse(Organization, await gql(t.access_token, "{ organization { id name } }"), "Linear organization").organization;
	} catch (e) {
		log(env, ctx, { level: "error", source: "console", kind: "error", outcome: "failed", integration: "linear", message: "Connect Linear failed", data: errorData("connect linear", e) });
		return page(`<p>Linear didn't accept the sign-in. <a href="/console/auth/linear">Try again</a>.</p>`, 502);
	}
	const installed = await first(AnyRow, env.DB.prepare("SELECT 1 FROM workspaces WHERE linear_org_id = ?").bind(org.id), "workspaces");
	if (!installed)
		return page(
			`<h1 style="font-size:1.25rem">Add Feanor to ${esc(org.name ?? "your Linear workspace")} first</h1>
<p>Feanor isn't added to this Linear workspace yet. <a href="/install/linear">Add to Linear</a>, then <a href="/console/auth/linear">connect again</a>.</p>`,
			409,
		);
	return redirect(ADD, consoleCookieWithOrg(env, session, org.id), clear(LINEAR_STATE, "/console/auth/linear"));
}
