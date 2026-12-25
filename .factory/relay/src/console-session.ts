// The console's session cookie: signed, and holding the GitHub login, user id and the user's OAuth
// token, encrypted. "Sign in with GitHub" (console-auth.ts) sets it, and an integration's sign-in adds
// the user's account there. Which repositories the user sees is decided in data/user-access.ts.
import { createHmac, timingSafeEqual } from "node:crypto";
import { encrypt } from "./crypto.ts";
import { ConsoleSession } from "./schemas/cookies.ts";
import type { Env } from "./types/env.ts";

export const COOKIE = "feanor_console";
const MAX_AGE = 60 * 60 * 24 * 7;

const sign = (env: Env, payload: string) => createHmac("sha256", env.TOKEN_ENCRYPTION_KEY ?? "").update(payload).digest("base64url");

/** A signed Set-Cookie value for `session`, expiring with it. */
function signedCookie(env: Env, session: ConsoleSession, now: number): string {
	const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
	const maxAge = Math.max(0, Math.floor((session.exp - now) / 1000));
	return `${COOKIE}=${payload}.${sign(env, payload)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

/**
 * A Set-Cookie value for a console session `{ login, id, token }`; the token is encrypted. The
 * session ends when the token does (`expiresIn`, seconds), or after a week if it doesn't expire:
 * a cookie that outlives its token signs the user in to a console that can't reach GitHub.
 */
export async function consoleCookie(
	env: Env,
	{ login, id, token, expiresIn }: { login: string; id: number; token: string; expiresIn?: number },
	now: number = Date.now(),
): Promise<string> {
	const age = expiresIn && expiresIn > 0 ? Math.min(MAX_AGE, expiresIn) : MAX_AGE;
	return signedCookie(env, { login, id, tok: await encrypt(env.TOKEN_ENCRYPTION_KEY, token), exp: now + age * 1000 }, now);
}

/** The same session with its Linear workspace set (Connect Linear, or the Linear app install). */
export const consoleCookieWithOrg = (env: Env, session: ConsoleSession, org: string, now: number = Date.now()): string =>
	signedCookie(env, { ...session, org }, now);

/** The verified session `{ login, id, tok, exp }` from a request's cookie, or null. */
export function readConsoleSession(env: Env, request: Request, now: number = Date.now()): ConsoleSession | null {
	const raw = new RegExp(`(?:^|; *)${COOKIE}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1];
	if (!raw || !env.TOKEN_ENCRYPTION_KEY) return null;
	const [payload, sig] = raw.split(".");
	const expected = Buffer.from(sign(env, payload ?? ""));
	const actual = Buffer.from(sig ?? "");
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
	try {
		// A payload that isn't JSON or doesn't match reads as signed out.
		const s = ConsoleSession.safeParse(JSON.parse(Buffer.from(payload ?? "", "base64url").toString()));
		return s.success && s.data.exp > now ? s.data : null;
	} catch {
		return null;
	}
}
