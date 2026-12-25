// Reports stage output to the control plane (hosted mode), authenticated with
// the job's GitHub Actions OIDC token, so the repository holds no Linear key.
// With FEANOR_RELAY_URL unset, the runner does not post to Linear.
import { OidcTokenResponse } from "./schemas/github.ts";
import { parse } from "./schemas/parse.ts";
import type { Env, FetchFn, RelayOptions } from "./types/io.ts";

export const relayUrl = (env: Env = process.env): string => env.FEANOR_RELAY_URL?.trim().replace(/\/+$/, "") || "";

/** The audience of the OIDC token: the control plane's origin. */
export const audience = (url: string): string => new URL(url).origin;

/** An error's message, with its cause's code or message when it has one (Node's fetch puts the reason there). */
export function causeText(e: unknown): string {
	if (!(e instanceof Error)) return String(e);
	const c: unknown = e.cause;
	if (c instanceof Error) {
		// Node's network errors carry a `code` such as UND_ERR_SOCKET or ECONNRESET.
		const code = "code" in c && typeof c.code === "string" ? c.code : "";
		return `${e.message} (${[code, c.message].filter(Boolean).join(": ")})`;
	}
	return e.message;
}

/**
 * `fetchFn`, retried once when the request fails on the network rather than with a response. The
 * runner reports after a run that can take ten minutes, and the first request after that can fail
 * on a connection that went stale in the meantime; a second try opens a new one. A response, even
 * an error status, is never retried.
 */
export function retryingFetch(fetchFn: FetchFn, delayMs = 1000): FetchFn {
	return async (url, init) => {
		try {
			return await fetchFn(url, init);
		} catch (e) {
			console.log(`Retrying ${new URL(url).host} after a network error: ${causeText(e)}`);
			await new Promise((r) => setTimeout(r, delayMs));
			try {
				return await fetchFn(url, init);
			} catch (again) {
				throw new Error(`${new URL(url).host}: ${causeText(again)}`);
			}
		}
	};
}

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

/** Sends `body` to `/runner/<route>` on the control plane, and returns its answer, whatever its status. */
export async function sendRelay(method: "POST" | "PUT", route: string, type: string, body: NonNullable<RequestInit["body"]>, { env = process.env, fetchFn = fetch, retryDelayMs }: RelayOptions = {}): Promise<Response> {
	const url = relayUrl(env);
	const send = retryingFetch(fetchFn, retryDelayMs);
	const token = await oidcToken(url, env, send);
	return send(`${url}/runner/${route}`, { method, headers: { "Content-Type": type, Authorization: `Bearer ${token}` }, body });
}

/** The error for an answer that refused a request. */
export const refused = async (route: string, r: Response): Promise<Error> => new Error(`relay /runner/${route}: ${r.status} ${(await r.text()).slice(0, 200)}`);

/** Posts to `/runner/<route>` on the control plane. Throws on failure. */
export async function report(route: string, body: unknown, options: RelayOptions = {}): Promise<void> {
	const r = await sendRelay("POST", route, "application/json", JSON.stringify(body), options);
	if (!r.ok) throw await refused(route, r);
}
