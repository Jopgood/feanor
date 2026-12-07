// Reports stage output to the control plane (hosted mode), authenticated with
// the job's GitHub Actions OIDC token, so the repository holds no Linear key.
// With FEANOR_RELAY_URL unset, the runner does not post to Linear.
import { OidcTokenResponse } from "./schemas/github.ts";
import { parse } from "./schemas/parse.ts";
import type { Env, FetchFn, RelayOptions } from "./types/io.ts";

export const relayUrl = (env: Env = process.env): string => env.FEANOR_RELAY_URL?.trim().replace(/\/+$/, "") || "";

/** The audience of the OIDC token: the control plane's origin. */
export const audience = (url: string): string => new URL(url).origin;

/** Requests an OIDC token for the control plane (needs `permissions: id-token: write`). */
export async function oidcToken(url: string, env: Env = process.env, fetchFn: FetchFn = fetch): Promise<string> {
	const base = env.ACTIONS_ID_TOKEN_REQUEST_URL;
	if (!base || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)
		throw new Error("no OIDC token available: the workflow needs `permissions: id-token: write`");
	const r = await fetchFn(`${base}${base.includes("?") ? "&" : "?"}audience=${encodeURIComponent(audience(url))}`, {
		headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
	});
	if (!r.ok) throw new Error(`OIDC token request failed: ${r.status}`);
	return parse(OidcTokenResponse, await r.json(), "GitHub Actions OIDC token response").value;
}

/** Posts to `/runner/<route>` on the control plane. Throws on failure. */
export async function report(route: string, body: unknown, { env = process.env, fetchFn = fetch }: RelayOptions = {}): Promise<void> {
	const url = relayUrl(env);
	const token = await oidcToken(url, env, fetchFn);
	const r = await fetchFn(`${url}/runner/${route}`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
		body: JSON.stringify(body),
	});
	if (!r.ok) throw new Error(`relay /runner/${route}: ${r.status} ${(await r.text()).slice(0, 200)}`);
}
