// The console's session is the relay's "Sign in with GitHub" cookie (`/console/auth/*`).
// The API answers 401 without one; the page then goes to sign-in and comes back here.

export const SIGN_OUT = "/console/auth/signout";

/** Where to send the browser to sign in, returning to the same path and query (and any hash) afterwards. */
export function signInUrl(loc: { pathname: string; search: string; hash: string }) {
	return `/console/auth/start?next=${encodeURIComponent(loc.pathname + loc.search + loc.hash)}`;
}

let leaving = false;

/** Sends the browser to sign-in once, however many requests come back 401 together. */
export function signIn() {
	if (leaving) return;
	leaving = true;
	location.assign(signInUrl(location));
}
