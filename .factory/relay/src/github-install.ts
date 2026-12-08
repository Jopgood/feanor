// The GitHub App install callback and "Sign in with GitHub" (the App's user authorization, shared
// by /setup and the console).
//
//   GET /install/github   → GitHub App install, or its callback (verifies the user)
//   GET /signin/github    → "Sign in with GitHub"
import { parse, SchemaError } from "../../runner/schemas/parse.ts";
import { all } from "./db.ts";
import { InstallationIdRow } from "./schemas/d1.ts";
import { OAuthToken, UserInstallations } from "./schemas/github.ts";
import { html, readSession, redirect, sessionCookie } from "./setup.ts";
import type { Env } from "./types/env.ts";

const SIGNIN = "feanor_signin";
const GH = { Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" };

const rows = <S extends Parameters<typeof all>[0]>(env: Env, schema: S, sql: string, ...args: unknown[]) =>
	all(schema, env.DB.prepare(sql).bind(...args), sql);

/** A same-origin path to return to after signing in; anything else becomes /setup. */
export const safeNext = (n: unknown): string => (typeof n === "string" && /^\/(?![/\\])/.test(n) ? n : "/setup");

/**
 * Starts "Sign in with GitHub": the App's own user authorization, with no settings page.
 * Shared by /setup and the console. `state` lives in a short-lived cookie, with where to return to.
 */
export function handleSignin(request: Request, env: Env): Response {
	const url = new URL(request.url);
	if (!env.GITHUB_APP_CLIENT_ID) return html("<p>GITHUB_APP_CLIENT_ID is not set.</p>", 500);
	const state = crypto.randomUUID();
	const next = safeNext(url.searchParams.get("next"));
	const q = new URLSearchParams({ client_id: env.GITHUB_APP_CLIENT_ID, redirect_uri: `${url.origin}/install/github`, state });
	return redirect(
		`https://github.com/login/oauth/authorize?${q}`,
		`${SIGNIN}=${state}:${encodeURIComponent(next)}; HttpOnly; Secure; SameSite=Lax; Path=/install/github; Max-Age=600`,
	);
}

/** The ids of the user's GitHub App installations, or an error page. */
async function userInstallations(env: Env, code: string, redirectUri?: string): Promise<{ error: Response } | { ids: number[] }> {
	const t = await fetch("https://github.com/login/oauth/access_token", {
		method: "POST",
		headers: { ...GH, "Content-Type": "application/json" },
		body: JSON.stringify({ client_id: env.GITHUB_APP_CLIENT_ID, client_secret: env.GITHUB_APP_CLIENT_SECRET, code, redirect_uri: redirectUri }),
	}).then(async (r) => parse(OAuthToken, await r.json(), "GitHub OAuth token response")).catch(logged<OAuthToken>({}));
	if (!t.access_token) return { error: html("<p>GitHub rejected the code. <a href=\"/signin/github\">Sign in with GitHub</a> again.</p>", 400) };
	const list = await fetch("https://api.github.com/user/installations", {
		headers: { ...GH, Authorization: `Bearer ${t.access_token}` },
	}).then(async (r) => (r.ok ? parse(UserInstallations, await r.json(), "GitHub user installations") : { installations: [] })).catch(logged({ installations: [] }));
	return { ids: (list.installations ?? []).map((i) => i.id) };
}

/** A fallback for a failed upstream read: a bad response is logged first. */
const logged = <T,>(fallback: T) => (e: unknown): T => {
	if (e instanceof SchemaError) console.log(e.message);
	return fallback;
};

export async function handleGithubInstall(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const id = Number(url.searchParams.get("installation_id"));
	const code = url.searchParams.get("code");
	if (!id && !code) {
		if (url.searchParams.get("setup_action") === "request")
			return html("<p>The install needs approval from an owner of the account. Come back when it is approved.</p>");
		if (!env.GITHUB_APP_SLUG) return html("<p>GITHUB_APP_SLUG is not set.</p>", 500);
		return redirect(`https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`);
	}
	// Anyone can forge this URL: GitHub's user authorization proves the user can see the installation.
	if (!code || !env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET)
		return html("<p>Could not verify the install. Enable “Request user authorization (OAuth) during installation” on the GitHub App.</p>", 400);
	const s = readSession(env, request);
	let next = "/setup";
	let inst: number[];
	if (id) {
		const r = await userInstallations(env, code);
		if ("error" in r) return r.error;
		if (!r.ids.includes(id)) return html("<p>That installation is not yours.</p>", 403);
		inst = [id];
	} else {
		// Sign-in: no installation_id. The state cookie proves this browser started it.
		const raw = /feanor_signin=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? "";
		const [state, enc] = [raw.slice(0, raw.indexOf(":")), raw.slice(raw.indexOf(":") + 1)];
		if (!raw.includes(":") || !state || state !== url.searchParams.get("state"))
			return html("<p>Bad sign-in request. <a href=\"/signin/github\">Sign in with GitHub</a> again.</p>", 400);
		next = safeNext(decodeURIComponent(enc));
		const r = await userInstallations(env, code, `${url.origin}/install/github`);
		if ("error" in r) return r.error;
		inst = (await rows(env, InstallationIdRow, "SELECT DISTINCT github_installation_id AS id FROM installations")).map((x) => x.id).filter((x) => r.ids.includes(x));
		if (!inst.length)
			return html(`<h1>No access</h1><p>You are signed in to GitHub, but you can't see any installation of the Feanor GitHub App${env.GITHUB_APP_SLUG ? ` (<a href="/install/github">install it</a>)` : ""}. Ask an owner of the account where it is installed.</p>`, 403);
	}
	return redirect(next, sessionCookie(env, { org: s?.org, inst: [...new Set([...(s?.inst ?? []), ...inst])] }), id ? undefined : `${SIGNIN}=; Path=/install/github; Max-Age=0`);
}
