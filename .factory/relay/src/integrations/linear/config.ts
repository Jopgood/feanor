// The only place the relay reads Linear credentials: each workspace's app token, from its connection.
import { parse } from "../../../../runner/schemas/parse.ts";
import { decrypt, encrypt } from "../../crypto.ts";
import { connectionRow, putConnection, routedAccount, someAccounts } from "../../data/connections.ts";
import { LinearToken } from "../../schemas/linear.ts";
import type { Access } from "../../types/access.ts";
import type { Env } from "../../types/env.ts";
import type { ConnectionKey } from "../../types/integration.ts";
import type { AgentConfig } from "../../types/linear.ts";

export const LINEAR = "linear";
/** The connection of workspace `org`. */
export const workspace = (org: string): ConnectionKey => ({ integration: LINEAR, account: org });

/** Linear agent config for a workspace, or null when it hasn't installed the app. */
export async function agentConfig(env: Env, org: string | null): Promise<AgentConfig | null> {
	const row = org === null ? null : await connectionRow(env.DB, workspace(org));
	if (!row) return null;
	let token = await decrypt(env.TOKEN_ENCRYPTION_KEY, row.secret_enc);
	// Refresh a day before expiry, when Linear gave us a refresh token.
	if (row.refresh_enc && row.expires_at && row.expires_at - Date.now() < 86_400_000) {
		const refreshed = await refreshToken(env, await decrypt(env.TOKEN_ENCRYPTION_KEY, row.refresh_enc));
		await saveWorkspace(env, org ?? "", row.bot_user_id, refreshed);
		token = refreshed.access_token;
	}
	return { appUserId: row.bot_user_id || undefined, appToken: token };
}

/** The config of the workspace a repository is linked to, or null when there is none. */
export async function linkedConfig(env: Env, access: Access, repo: string): Promise<AgentConfig | null> {
	return agentConfig(env, await routedAccount(access, env.DB, LINEAR, repo));
}

/** The Linear workspace a repo is linked to, else the only workspace there is. */
export async function workspaceFor(env: Env, access: Access, repo: string): Promise<string | null> {
	const linked = await routedAccount(access, env.DB, LINEAR, repo);
	if (linked) return linked;
	const orgs = await someAccounts(env.DB, LINEAR);
	return orgs.length === 1 ? (orgs[0] ?? null) : null;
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
const refreshToken = (env: Env, refresh: string): Promise<LinearToken> => tokenRequest(env, { grant_type: "refresh_token", refresh_token: refresh });

/** Stores a workspace's app token (and refresh token) encrypted. */
export async function saveWorkspace(env: Env, org: string, appUserId: string | null | undefined, t: LinearToken): Promise<void> {
	const key = env.TOKEN_ENCRYPTION_KEY;
	await putConnection(env.DB, {
		...workspace(org),
		secretEnc: await encrypt(key, t.access_token),
		refreshEnc: t.refresh_token ? await encrypt(key, t.refresh_token) : null,
		botUserId: appUserId ?? null,
		expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : null,
	});
}
