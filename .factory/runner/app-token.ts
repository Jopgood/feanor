// The factory acts on GitHub as the Feanor GitHub App, not as the workflow's
// own `github.token`: GitHub starts no workflows for pushes or pull requests
// made with `github.token`, so CI would never run on a factory pull request.
// The runner asks the control plane for an installation token (scoped to this
// repository, authenticated with the job's OIDC token) and uses it for `gh`
// and `git push`. Installation tokens last an hour, so it is minted again
// before it gets old. Without FEANOR_RELAY_URL, or if minting fails, the
// workflow's own token stays in use.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { oidcToken, relayUrl } from "./report.ts";
import { holdToken } from "./trace-capture.ts";
import { parse } from "./schemas/parse.ts";
import { AppTokenResponse } from "./schemas/relay.ts";
import type { AppTokenOptions, Env, RelayOptions } from "./types/io.ts";

export const MAX_AGE_MS = 30 * 60 * 1000;

let mintedAt = 0;

/** The file git's credential helper reads the App's token from, or null outside a job. */
export const tokenFile = (env: Env): string | null => (env.RUNNER_TEMP ? join(env.RUNNER_TEMP, "feanor-gh-token") : null);

/** Fetches a fresh installation token from the control plane. Throws on failure. */
export async function fetchAppToken({ env = process.env, fetchFn = fetch }: RelayOptions = {}): Promise<string> {
	const url = relayUrl(env);
	const oidc = await oidcToken(url, env, fetchFn);
	const r = await fetchFn(`${url}/runner/token`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${oidc}` },
		body: "{}",
	});
	if (!r.ok) throw new Error(`relay /runner/token: ${r.status}`);
	return parse(AppTokenResponse, await r.json(), "relay /runner/token response").token;
}

/**
 * Makes `env.GH_TOKEN` an installation token, minting again when the last one is
 * older than MAX_AGE_MS. Git reads the token from a file through a credential
 * helper, so a refresh also reaches git processes already running.
 */
export async function ensureAppToken({
	env = process.env,
	fetchFn = fetch,
	now = Date.now(),
	log = console.log,
	run = spawnSync,
}: AppTokenOptions = {}): Promise<boolean> {
	if (!relayUrl(env) || env.FACTORY_DRY_RUN === "1") return false;
	if (mintedAt && now - mintedAt < MAX_AGE_MS) return true;
	let token: string;
	try {
		token = await fetchAppToken({ env, fetchFn });
	} catch (e) {
		const why = e instanceof Error ? e.message : String(e);
		log(`::warning::Could not get a GitHub App token (${why}); using the workflow's token, so CI may not start on factory pull requests.`);
		return false;
	}
	log(`::add-mask::${token}`);
	// Both can be in a transcript: the one replaced here is no longer in the environment to be found.
	if (env.GH_TOKEN) holdToken(env.GH_TOKEN, env, log);
	holdToken(token, env, log);
	env.GH_TOKEN = token;
	const file = tokenFile(env);
	if (file) {
		writeFileSync(file, token, { mode: 0o600 });
		chmodSync(file, 0o600);
		// Replace checkout's own credential with the App's, read fresh on each push.
		const helper = `!f() { echo username=x-access-token; echo "password=$(cat '${file}')"; }; f`;
		run("git", ["config", "--global", "--replace-all", "credential.helper", helper]);
	}
	mintedAt = now;
	return true;
}
