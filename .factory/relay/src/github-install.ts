// The GitHub App install callback and the old "Sign in with GitHub" path. Both end in the console's
// Add a project flow (`/#/add`), which signs in with its own session (console-auth.ts).
//
//   GET /install/github   → GitHub App install, or its callback (install, update or sign-in)
//   GET /signin/github    → the console's sign-in, returning to Add a project
//
// Nothing here writes a session: the `installation_repositories` webhook records the installation,
// and the console checks the signed-in user's access on every route (projects.ts).
import type { Env } from "./types/env.ts";

/** Where every install and sign-in path ends: the console's Add a project flow. */
export const ADD_PROJECT = "/#/add";

const SIGNIN = "feanor_signin";

/** A same-origin path to return to after signing in; anything else becomes Add a project. */
export const safeNext = (n: unknown): string => (typeof n === "string" && /^\/(?![/\\])/.test(n) ? n : ADD_PROJECT);

const html = (body: string, status = 200) =>
	new Response(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Feanor</title>
<style>body{font:16px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem}</style>${body}`, {
		status,
		headers: { "Content-Type": "text/html; charset=utf-8" },
	});

const redirect = (to: string, ...cookies: string[]) => {
	const h = new Headers({ Location: to });
	for (const c of cookies) h.append("Set-Cookie", c);
	return new Response(null, { status: 302, headers: h });
};

/** The console's sign-in, then `next` (Add a project by default). */
export function handleSignin(request: Request): Response {
	const next = safeNext(new URL(request.url).searchParams.get("next"));
	return redirect(`/console/auth/start?next=${encodeURIComponent(next)}`);
}

/**
 * The GitHub App's setup URL. Without parameters it starts the install on GitHub. GitHub sends the
 * user back here after an install or an update ("Redirect on update"), and the old sign-in returned
 * here too: all of them go to Add a project, which lists what the user can reach.
 */
export function handleGithubInstall(request: Request, env: Env): Response {
	const q = new URL(request.url).searchParams;
	if (q.get("setup_action") === "request")
		return html("<p>The install needs approval from an owner of the account. Come back when it is approved.</p>");
	if (q.get("installation_id") || q.get("setup_action") || q.get("code"))
		// Clears the old sign-in's state cookie, in case one is still set.
		return redirect(ADD_PROJECT, `${SIGNIN}=; Path=/install/github; Max-Age=0`);
	if (!env.GITHUB_APP_SLUG) return html("<p>GITHUB_APP_SLUG is not set.</p>", 500);
	return redirect(`https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`);
}
