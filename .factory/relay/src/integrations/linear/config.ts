// The only place the relay reads Linear credentials: each workspace's app token, from its connection.
import { parse } from "../../../../runner/schemas/parse.ts";
import { decrypt, encrypt } from "../../crypto.ts";
import { connectionRow, putConnection, routedAccounts } from "../../data/connections.ts";
import { LinearToken } from "../../schemas/linear.ts";
import type { Access } from "../../types/access.ts";
import type { Env } from "../../types/env.ts";
import type { ConnectionKey, Origin } from "../../types/integration.ts";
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

/** The configs of the workspaces a task's repository is connected to, the task's own first. */
export async function linkedConfigs(env: Env, access: Access, { repo, account }: Pick<Origin, "repo" | "account">): Promise<AgentConfig[]> {
	const orgs = await routedAccounts(access, env.DB, LINEAR, repo);
	orgs.sort((a, b) => Number(b === account) - Number(a === account));
	const configs = await Promise.all(orgs.map((org) => agentConfig(env, org)));
	return configs.filter((c) => c !== null);
}

/**
 * The workspace a task's messages go to: the one it was asked in, or for a task from before that was
 * kept, the first its repository is connected to. Null once the repository is disconnected from it:
 * the task then talks only in the console (specs/integrations.md, behavior 7).
 */
export async function workspaceFor(env: Env, access: Access, { repo, account }: Pick<Origin, "repo" | "account">): Promise<string | null> {
	const orgs = await routedAccounts(access, env.DB, LINEAR, repo);
	return (account ? orgs.find((o) => o === account) : orgs[0]) ?? null;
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
