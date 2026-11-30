// The only place the relay reads credentials. `single` mode (the default) reads
// env vars exactly as before. `hosted` mode reads D1 and mints GitHub App
// installation tokens (specs/feanor-app.md).
import { decrypt, encrypt } from "./crypto.js";

export const AGENT_NAMES = ["feanor", "factory"];

export const mode = (env) => (env.FEANOR_MODE === "hosted" ? "hosted" : "single");

/** Linear agent config for a workspace. */
export async function agentConfig(env, workspace) {
	if (mode(env) === "hosted") return hostedAgentConfig(env, workspace);
	return {
		name: env.AGENT_NAME || AGENT_NAMES[0],
		names: AGENT_NAMES,
		appUserId: env.LINEAR_APP_USER_ID || undefined,
		appToken: env.LINEAR_APP_TOKEN || undefined,
		webhookSecret: env.LINEAR_AGENT_WEBHOOK_SECRET || env.LINEAR_WEBHOOK_SECRET,
	};
}

async function hostedAgentConfig(env, org) {
	const row = await env.DB.prepare("SELECT * FROM workspaces WHERE linear_org_id = ?").bind(org).first();
	if (!row) return null;
	let token = await decrypt(env.TOKEN_ENCRYPTION_KEY, row.app_token_enc);
	// Refresh a day before expiry, when Linear gave us a refresh token.
	if (row.refresh_token_enc && row.expires_at && row.expires_at - Date.now() < 86_400_000) {
		const refreshed = await refreshToken(env, await decrypt(env.TOKEN_ENCRYPTION_KEY, row.refresh_token_enc));
		await saveWorkspace(env, org, row.app_user_id, refreshed);
		token = refreshed.access_token;
	}
	return {
		name: env.AGENT_NAME || AGENT_NAMES[0],
		names: AGENT_NAMES,
		appUserId: row.app_user_id || undefined,
		appToken: token,
		webhookSecret: env.LINEAR_AGENT_WEBHOOK_SECRET || env.LINEAR_WEBHOOK_SECRET,
	};
}

const tokenRequest = async (env, params) => {
	const r = await fetch("https://api.linear.app/oauth/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: env.LINEAR_CLIENT_ID,
			client_secret: env.LINEAR_CLIENT_SECRET,
			...params,
		}),
	});
	if (!r.ok) throw new Error(`Linear token request failed: ${r.status}`);
	return r.json();
};

export const exchangeCode = (env, code, redirectUri) =>
	tokenRequest(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri });
export const refreshToken = (env, refresh) =>
	tokenRequest(env, { grant_type: "refresh_token", refresh_token: refresh });

/** Stores a workspace's app token (and refresh token) encrypted. */
export async function saveWorkspace(env, org, appUserId, t) {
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
export async function githubAuth(env, repo = env.GITHUB_REPO) {
	if (mode(env) !== "hosted") return { repo, token: env.GITHUB_TOKEN };
	return { repo, token: await installationToken(env, repo) };
}

const b64url = (u8) => Buffer.from(u8).toString("base64url");

/** An RS256 JWT that authenticates as the GitHub App itself (valid 9 minutes). */
export async function appJwt(env, now = Date.now()) {
	if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) throw new Error("GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY are not set");
	// The key must be PKCS#8 ("BEGIN PRIVATE KEY"); convert GitHub's PKCS#1 download first.
	const der = Buffer.from(env.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, "\n").replace(/-----[^-]+-----|\s/g, ""), "base64");
	const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
	const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
	const iat = Math.floor(now / 1000);
	const input = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iat: iat - 60, exp: iat + 540, iss: String(env.GITHUB_APP_ID) })}`;
	const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input));
	return `${input}.${b64url(new Uint8Array(sig))}`;
}

/** Mints a short-lived installation token for a repo, scoped to that repo. */
export async function installationToken(env, repo) {
	const row = await env.DB.prepare("SELECT github_installation_id AS id FROM installations WHERE repo = ?")
		.bind(String(repo).toLowerCase()).first();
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
	return (await r.json()).token;
}
