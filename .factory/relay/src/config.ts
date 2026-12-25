// The only place the relay reads its GitHub App's credentials, for installation tokens
// (specs/feanor-app.md). An integration's own credentials are read in its folder (src/integrations/).
import { parse } from "../../runner/schemas/parse.ts";
import { defaultsInstallationId, installationId } from "./data/installations.ts";
import { InstallationToken } from "./schemas/github.ts";
import type { Access } from "./types/access.ts";
import type { GitHubAuth } from "./types/config.ts";
import type { Env } from "./types/env.ts";

/** The repo to dispatch to (default: GITHUB_REPO) and a token for it, when `access` can see it. */
export async function githubAuth(env: Env, access: Access, repo: string = env.GITHUB_REPO ?? ""): Promise<GitHubAuth> {
	return { repo, token: await installationToken(env, access, repo) };
}

/** Whether `repo` is Feanor's defaults repository (TEMPLATE_REPO), whose `.factory/` every repository falls back to. */
export const isDefaultsRepo = (env: Env, repo: string): boolean => repo.toLowerCase() === (env.TEMPLATE_REPO || "Jopgood/feanor").toLowerCase();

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

/**
 * Mints a short-lived installation token for a repo, scoped to that repo. `access` must see the
 * repository, except Feanor's defaults repository, which every request reads its defaults from.
 */
export async function installationToken(env: Env, access: Access, repo: string): Promise<string> {
	const id = isDefaultsRepo(env, repo) ? await defaultsInstallationId(env) : await installationId(access, env.DB, repo);
	if (id === null) throw new Error(`the GitHub App is not installed on ${repo}`);
	const r = await fetch(`https://api.github.com/app/installations/${id}/access_tokens`, {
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
