// The only place the relay reads credentials: Linear tokens from D1, and GitHub
// App installation tokens (specs/feanor-app.md).
import { parse } from "../../runner/schemas/parse.ts";
import { decrypt, encrypt } from "./crypto.ts";
import { all, first } from "./db.ts";
import { InstallationIdRow, OrgRow, WorkspaceRow } from "./schemas/d1.ts";
import { InstallationToken } from "./schemas/github.ts";
import { LinearToken } from "./schemas/linear.ts";
import type { AgentConfig, GitHubAuth } from "./types/config.ts";
import type { Env } from "./types/env.ts";

export const AGENT_NAMES = ["feanor", "factory"];

/** Linear agent config for a workspace, or null when it hasn't installed the app. */
export async function agentConfig(env: Env, org: string | null): Promise<AgentConfig | null> {
	const row = await first(WorkspaceRow, env.DB.prepare("SELECT * FROM workspaces WHERE linear_org_id = ?").bind(org), "workspaces");
	if (!row) return null;
	let token = await decrypt(env.TOKEN_ENCRYPTION_KEY, row.app_token_enc);
	// Refresh a day before expiry, when Linear gave us a refresh token.
	if (row.refresh_token_enc && row.expires_at && row.expires_at - Date.now() < 86_400_000) {
		const refreshed = await refreshToken(env, await decrypt(env.TOKEN_ENCRYPTION_KEY, row.refresh_token_enc));
		await saveWorkspace(env, org ?? "", row.app_user_id, refreshed);
		token = refreshed.access_token;
	}
	return {
		name: env.AGENT_NAME || AGENT_NAMES[0] || "feanor",
		names: AGENT_NAMES,
		appUserId: row.app_user_id || undefined,
		appToken: token,
		webhookSecret: env.LINEAR_AGENT_WEBHOOK_SECRET,
	};
}

/** The Linear workspace `repo` is linked to, or null. */
export const linkedOrg = (env: Env, repo: string): Promise<{ linear_org_id: string } | null> =>
	first(OrgRow, env.DB.prepare("SELECT linear_org_id FROM links WHERE repo = ?").bind(repo), "links");

/** The Linear workspace a repo is linked to, else the only workspace there is. */
export async function workspaceFor(env: Env, repo: string): Promise<string | null> {
	const link = await linkedOrg(env, repo);
	if (link) return link.linear_org_id;
	const orgs = await all(OrgRow, env.DB.prepare("SELECT linear_org_id FROM workspaces LIMIT 2"), "workspaces");
	return orgs.length === 1 ? (orgs[0]?.linear_org_id ?? null) : null;
}

const tokenRequest = async (env: Env, params: Record<string, string>): Promise<LinearToken> => {
	const r = await fetch("https://api.linear.app/oauth/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: env.LINEAR_CLIENT_ID ?? "",
			client_secret: env.LINEAR_CLIENT_SECRET ?? "",
			...params,
		}),
	});
	if (!r.ok) throw new Error(`Linear token request failed: ${r.status}`);
	return parse(LinearToken, await r.json(), "Linear token response");
};

export const exchangeCode = (env: Env, code: string, redirectUri: string): Promise<LinearToken> =>
	tokenRequest(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri });
export const refreshToken = (env: Env, refresh: string): Promise<LinearToken> =>
	tokenRequest(env, { grant_type: "refresh_token", refresh_token: refresh });

/** Stores a workspace's app token (and refresh token) encrypted. */
export async function saveWorkspace(env: Env, org: string, appUserId: string | null | undefined, t: LinearToken): Promise<void> {
	const key = env.TOKEN_ENCRYPTION_KEY;
	const refresh = t.refresh_token ? await encrypt(key, t.refresh_token) : null;
	const expires = t.expires_in ? Date.now() + t.expires_in * 1000 : null;
	await env.DB.prepare(
		`INSERT INTO workspaces (linear_org_id, app_token_enc, refresh_token_enc, app_user_id, expires_at)
		 VALUES (?1, ?2, ?3, ?4, ?5)
		 ON CONFLICT(linear_org_id) DO UPDATE SET app_token_enc = ?2, refresh_token_enc = ?3,
		   app_user_id = COALESCE(?4, app_user_id), expires_at = ?5`,
	).bind(org, await encrypt(key, t.access_token), refresh, appUserId ?? null, expires).run();
}

/** The repo to dispatch to and a token for it. */
export async function githubAuth(env: Env, repo: string = env.GITHUB_REPO ?? ""): Promise<GitHubAuth> {
	return { repo, token: await installationToken(env, repo) };
}

const b64url = (u8: Uint8Array) => Buffer.from(u8).toString("base64url");

/** An RS256 JWT that authenticates as the GitHub App itself (valid 9 minutes). */
export async function appJwt(env: Env, now: number = Date.now()): Promise<string> {
	if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) throw new Error("GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY are not set");
	// The key must be PKCS#8 ("BEGIN PRIVATE KEY"); convert GitHub's PKCS#1 download first.
	const der = Buffer.from(env.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, "\n").replace(/-----[^-]+-----|\s/g, ""), "base64");
	const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
	const enc = (o: object) => b64url(new TextEncoder().encode(JSON.stringify(o)));
	const iat = Math.floor(now / 1000);
	const input = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iat: iat - 60, exp: iat + 540, iss: String(env.GITHUB_APP_ID) })}`;
	const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input));
	return `${input}.${b64url(new Uint8Array(sig))}`;
}

/** Mints a short-lived installation token for a repo, scoped to that repo. */
export async function installationToken(env: Env, repo: string): Promise<string> {
	const row = await first(
		InstallationIdRow,
		env.DB.prepare("SELECT github_installation_id AS id FROM installations WHERE repo = ?").bind(String(repo).toLowerCase()),
		"installations",
	);
	if (!row) throw new Error(`the GitHub App is not installed on ${repo}`);
	const r = await fetch(`https://api.github.com/app/installations/${row.id}/access_tokens`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${await appJwt(env)}`,
			Accept: "application/vnd.github+json",
			"Content-Type": "application/json",
			"User-Agent": "feanor-relay",
		},
		body: JSON.stringify({ repositories: [String(repo).split("/")[1]] }),
	});
	if (!r.ok) throw new Error(`installation token for ${repo}: ${r.status}`);
	return parse(InstallationToken, await r.json(), "GitHub installation token").token;
}
