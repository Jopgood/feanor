// Linear's two OAuth flows: "Add to Linear" (`/install/linear`), which stores the workspace's app
// token, and Connect Linear (`/console/auth/linear`; specs/add-a-project.md, behavior 5), which only
// learns which workspace a console user is in.
import { parse } from "../../../../runner/schemas/parse.ts";
import { consoleCookieWithOrg, readConsoleSession } from "../../console-session.ts";
import { findConnection } from "../../data/connections.ts";
import { safeNext } from "../../github-install.ts";
import { errorData, log } from "../../log.ts";
import type { ConsoleSession } from "../../schemas/cookies.ts";
import { Organization, OrganizationViewer } from "../../schemas/linear.ts";
import type { Env } from "../../types/env.ts";
import { gql } from "./client.ts";
import { exchangeCode, saveWorkspace, workspace } from "./config.ts";

const SCOPES = "read,write,app:assignable,app:mentionable";
const text = (body: string, status: number) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
const redirect = (to: string, ...cookies: string[]) => {
	const headers = new Headers({ Location: to });
	for (const c of cookies) headers.append("Set-Cookie", c);
	return new Response(null, { status: 302, headers });
};
const cookieOf = (request: Request, name: string) => new RegExp(`(?:^|; *)${name}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1];

// Both flows return to the page that started them (`?next=/r/owner/name/integrations`), or to Add a
// project. The page is kept beside the state, in its cookie: `<state>` or `<state>:<page>`.
const nextOf = (request: Request): string | null => new URL(request.url).searchParams.get("next");
const stateCookie = (state: string, next: string | null): string => (next ? `${state}:${encodeURIComponent(safeNext(next))}` : state);
/** The state this browser was given, and where to return to. */
function readState(request: Request, name: string): { state: string; next: string } {
	const [state = "", next] = (cookieOf(request, name) ?? "").split(":");
	try {
		return { state, next: safeNext(next && decodeURIComponent(next)) };
	} catch {
		return { state, next: safeNext(null) };
	}
}
const withNext = (path: string, next: string): string => `${path}?next=${encodeURIComponent(next)}`;

// ---------- Add to Linear ----------

const installRedirect = (request: Request) => `${new URL(request.url).origin}/install/linear/callback`;

export async function startInstall(request: Request, env: Env): Promise<Response> {
	const state = crypto.randomUUID();
	const q = new URLSearchParams({
		client_id: env.LINEAR_CLIENT_ID ?? "",
		redirect_uri: installRedirect(request),
		response_type: "code",
		scope: SCOPES,
		actor: "app",
		state,
	});
	return redirect(`https://linear.app/oauth/authorize?${q}`, `feanor_oauth=${stateCookie(state, nextOf(request))}; HttpOnly; Secure; SameSite=Lax; Path=/install/linear; Max-Age=600`);
}

export async function finishInstall(request: Request, env: Env): Promise<Response> {
	const q = new URL(request.url).searchParams;
	const code = q.get("code");
	const { state, next } = readState(request, "feanor_oauth");
	if (!code || !state || state !== q.get("state")) return text("bad install request", 400);
	const t = await exchangeCode(env, code, installRedirect(request));
	const { organization, viewer } = parse(
		OrganizationViewer,
		await gql(t.access_token, "{ organization { id name } viewer { id } }"),
		"Linear organization",
	);
	await saveWorkspace(env, organization.id, viewer.id, t);
	// A console user who adds Feanor to Linear is connected to that workspace too.
	const session = readConsoleSession(env, request);
	return redirect(next, ...(session ? [consoleCookieWithOrg(env, session, organization.id)] : []));
}

// ---------- Connect Linear ----------

const STATE = "feanor_linear_state";
const PATH = "/console/auth/linear";
const page = (body: string, status = 200) =>
	new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Connect Linear · Feanor</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5">${body}`,
		{ status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
	);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const userRedirect = (request: Request) => `${new URL(request.url).origin}${PATH}/callback`;
const unset = (env: Env) => (env.LINEAR_CLIENT_ID && env.LINEAR_CLIENT_SECRET ? null : text("LINEAR_CLIENT_ID and LINEAR_CLIENT_SECRET must be set.", 500));

/** Connect Linear: a Linear user OAuth with the read scope, only to learn which workspace the user is in. */
export async function startIdentify(request: Request, env: Env): Promise<Response> {
	const missing = unset(env);
	if (missing) return missing;
	const state = crypto.randomUUID();
	const q = new URLSearchParams({ client_id: env.LINEAR_CLIENT_ID ?? "", redirect_uri: userRedirect(request), response_type: "code", scope: "read", actor: "user", state });
	return redirect(`https://linear.app/oauth/authorize?${q}`, `${STATE}=${stateCookie(state, nextOf(request))}; HttpOnly; Secure; SameSite=Lax; Path=${PATH}; Max-Age=600`);
}

/**
 * That workspace must have added Feanor (`connections`); then it is stored in the console cookie.
 * The user's Linear token is used once and not kept.
 */
export async function finishIdentify(request: Request, env: Env, session: ConsoleSession, ctx: ExecutionContext | undefined): Promise<Response> {
	const missing = unset(env);
	if (missing) return missing;
	const q = new URL(request.url).searchParams;
	const { state, next } = readState(request, STATE);
	const code = q.get("code");
	if (!code || !state || state !== q.get("state")) return page(`<p>Bad Connect Linear request. <a href="${withNext(PATH, next)}">Start again</a>.</p>`, 400);
	let org: { id: string; name?: string | undefined };
	try {
		const t = await exchangeCode(env, code, userRedirect(request));
		org = parse(Organization, await gql(t.access_token, "{ organization { id name } }"), "Linear organization").organization;
	} catch (e) {
		log(env, ctx, { level: "error", source: "console", kind: "error", outcome: "failed", integration: "linear", message: "Connect Linear failed", data: errorData("connect linear", e) });
		return page(`<p>Linear didn't accept the sign-in. <a href="${withNext(PATH, next)}">Try again</a>.</p>`, 502);
	}
	if (!(await findConnection(env.DB, workspace(org.id))))
		return page(
			`<h1 style="font-size:1.25rem">Add Feanor to ${esc(org.name ?? "your Linear workspace")} first</h1>
<p>Feanor isn't added to this Linear workspace yet. <a href="${withNext("/install/linear", next)}">Add to Linear</a>, then <a href="${withNext(PATH, next)}">connect again</a>.</p>`,
			409,
		);
	return redirect(next, consoleCookieWithOrg(env, session, org.id), `${STATE}=; HttpOnly; Secure; SameSite=Lax; Path=${PATH}; Max-Age=0`);
}
