// "Sign in with GitHub" for the hosted console (specs/console-all-repositories.md).
//
//   GET /console/auth/start?next=/path   → GitHub's user authorization (the App's)
//   GET /console/auth/callback           → exchanges the code, sets the console cookie
//   GET /console/auth/signout            → clears it, then shows /console/auth/signedout
//   GET /console/auth/<integration>      → that integration's sign-in for the user (Connect Linear)
//   GET /console/auth/<integration>/callback → stores the user's account there in the console cookie
//
// The cookie is in console-session.ts.
import { parse, SchemaError } from "../../runner/schemas/parse.ts";
import { consoleCookie, COOKIE, readConsoleSession } from "./console-session.ts";
import { safeNext } from "./github-install.ts";
import { integrations } from "./integrations/index.ts";
import { errorData, log } from "./log.ts";
import { OAuthToken, User } from "./schemas/github.ts";
import type { Env } from "./types/env.ts";
import type { FetchFn } from "./types/fetch.ts";

const STATE = "feanor_console_state";
const GH = { Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" };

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
	const [, name = "", back] = /^\/console\/auth\/([a-z]+)(\/callback)?$/.exec(url.pathname) ?? [];
	const identify = integrations(env).get(name)?.identify;
	if (identify) {
		const session = readConsoleSession(env, request);
		if (!session) return redirect(`/console/auth/start?next=${encodeURIComponent(safeNext(url.searchParams.get("next")))}`);
		return back ? identify.callback(request, env, session, ctx) : identify.start(request, env, session);
	}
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
