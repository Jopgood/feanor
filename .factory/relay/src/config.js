// The only place the relay reads credentials. `single` mode (the default) reads
// env vars exactly as before. `hosted` mode will read D1 and mint GitHub App
// installation tokens (steps 2 and 3 of specs/feanor-app.md).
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
	// ponytail: hosted mode reads the repo and token from env until step 3 (GitHub App).
	return { repo, token: env.GITHUB_TOKEN };
}
