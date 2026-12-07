// The setup page (hosted mode): after both installs, link a Linear team/project
// to a repository, and open a pull request that adds `.factory/` and the
// workflow from a template. The control plane stores only links and credentials.
//
// The GitHub App install and "Sign in with GitHub" are in github-install.ts, and the template pull
// request in setup-pr.ts.
//
//   GET  /setup                 → the page
//   POST /setup/link            → one repo per team/project (upsert)
//   POST /setup/template        → template pull request on a linked repo
import { createHmac, timingSafeEqual } from "node:crypto";
import { all } from "./db.ts";
import { errorText } from "./errors.ts";
import { teamsOf } from "./linear-teams.ts";
import { SetupSession } from "./schemas/cookies.ts";
import { AnyRow, LinkRow, RepoRow } from "./schemas/d1.ts";
import { openTemplatePr } from "./setup-pr.ts";
import type { Env } from "./types/env.ts";

const COOKIE = "feanor_session";
const MAX_AGE = 60 * 60 * 24 * 7;
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const html = (body: string, status = 200, headers: Record<string, string> = {}) =>
	new Response(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Feanor setup</title>
<style>body{font:16px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem}select,button{font:inherit;padding:.3rem}li{margin:.4rem 0}code{background:#eee;padding:0 .25rem}</style>${body}`, {
		status,
		headers: { "Content-Type": "text/html; charset=utf-8", ...headers },
	});

// ---------- session: a signed cookie naming the Linear org and verified installations ----------

const sign = (env: Env, payload: string) => createHmac("sha256", env.TOKEN_ENCRYPTION_KEY ?? "").update(payload).digest("base64url");

export function sessionCookie(env: Env, session: Omit<SetupSession, "exp">, now: number = Date.now()): string {
	const payload = Buffer.from(JSON.stringify({ ...session, exp: now + MAX_AGE * 1000 })).toString("base64url");
	return `${COOKIE}=${payload}.${sign(env, payload)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${MAX_AGE}`;
}

export function readSession(env: Env, request: Request, now: number = Date.now()): SetupSession | null {
	const raw = /feanor_session=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
	if (!raw || !env.TOKEN_ENCRYPTION_KEY) return null;
	const [payload, sig] = raw.split(".");
	const expected = Buffer.from(sign(env, payload ?? ""));
	const actual = Buffer.from(sig ?? "");
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
	// A payload that isn't JSON or doesn't match reads as signed out.
	let data: unknown;
	try {
		data = JSON.parse(Buffer.from(payload ?? "", "base64url").toString());
	} catch {
		return null;
	}
	const s = SetupSession.safeParse(data);
	return s.success && s.data.exp > now ? s.data : null;
}

export const redirect = (to: string, ...cookies: (string | undefined)[]) => {
	const h = new Headers({ Location: to });
	for (const c of cookies) if (c) h.append("Set-Cookie", c);
	return new Response(null, { status: 302, headers: h });
};

// ---------- the page ----------

const rows = <S extends Parameters<typeof all>[0]>(env: Env, schema: S, sql: string, ...args: unknown[]) =>
	all(schema, env.DB.prepare(sql).bind(...args), sql);

const reposOf = async (env: Env, inst: number[]) =>
	(await Promise.all(inst.map((i) => rows(env, RepoRow, "SELECT repo FROM installations WHERE github_installation_id = ?", i))))
		.flat().map((r) => r.repo).sort();

export async function handleSetup(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const s = readSession(env, request);
	if (!s || (!s.org && !s.inst?.length)) return signedOut(request, env);
	if (request.method === "GET" && url.pathname === "/setup") return page(env, s, url);
	if (request.method !== "POST") return html("<p>not found</p>", 404);
	// SameSite=Lax already blocks cross-site posts; check the origin as well.
	if (request.headers.get("origin") && request.headers.get("origin") !== url.origin) return html("<p>bad origin</p>", 403);
	const form = await request.formData();
	if (url.pathname === "/setup/link") return link(env, s, form);
	if (url.pathname === "/setup/template") return template(env, s, form);
	return html("<p>not found</p>", 404);
}

/** What to show without a usable session: the sign-in, or the install when the App has none we can see. */
async function signedOut(request: Request, env: Env): Promise<Response> {
	const expired = /feanor_session=/.test(request.headers.get("cookie") ?? "");
	const installed = (await rows(env, AnyRow, "SELECT 1 FROM installations LIMIT 1")).length > 0;
	return html(`<h1>Set up Feanor</h1>${expired ? "<p>Your session has expired. Sign in again to continue.</p>" : ""}
<p><a href="/install/linear">1. Add to Linear</a></p>
<p>${installed ? `<a href="/signin/github">2. Sign in with GitHub</a>` : `<a href="/install/github">2. Install the GitHub App</a>`}</p>`);
}

async function page(env: Env, s: SetupSession, url: URL): Promise<Response> {
	const repos = await reposOf(env, s.inst ?? []);
	const teams = s.org ? await teamsOf(env, s.org).catch(() => null) : null;
	const links = s.org ? await rows(env, LinkRow, "SELECT * FROM links WHERE linear_org_id = ? ORDER BY linear_team_id, linear_project_id", s.org) : [];
	const scopes = (teams ?? []).flatMap((t) => [
		{ team: t.id, project: "", name: `${t.name} (whole team)` },
		...t.projects.nodes.map((p) => ({ team: t.id, project: p.id, name: `${t.name} / ${p.name}` })),
	]);
	const nameOf = (l: LinkRow) => scopes.find((c) => c.team === l.linear_team_id && c.project === l.linear_project_id)?.name ?? `${l.linear_team_id} ${l.linear_project_id}`.trim();
	const pr = url.searchParams.get("pr");
	const notice = pr ? `<p><strong>Pull request opened:</strong> <a href="${esc(pr)}">${esc(pr)}</a></p>` : "";
	const installed = s.inst?.length || (await rows(env, AnyRow, "SELECT 1 FROM installations LIMIT 1")).length > 0;
	const missing = [!s.org && `<a href="/install/linear">Add to Linear</a>`,
		!s.inst?.length && (installed ? `<a href="/signin/github">Sign in with GitHub</a> to make changes` : `<a href="/install/github">Install the GitHub App</a>`)].filter(Boolean);
	return html(`<h1>Set up Feanor</h1>${notice}
${missing.length ? `<p>Still to do: ${missing.join(" and ")}.</p>` : ""}
<h2>Links</h2>
<ul>${links.map((l) => `<li>${esc(nameOf(l))} → <code>${esc(l.repo)}</code>
<form method=post action=/setup/template style=display:inline><input type=hidden name=repo value="${esc(l.repo)}"><button>Open template pull request</button></form></li>`).join("") || "<li>No links yet.</li>"}</ul>
${scopes.length && repos.length ? `<form method=post action=/setup/link>
<select name=scope>${scopes.map((c, i) => `<option value=${i}>${esc(c.name)}</option>`).join("")}</select> →
<select name=repo>${repos.map((r) => `<option>${esc(r)}</option>`).join("")}</select>
<button>Link</button></form>` : "<p>Install both apps to link a team or project to a repository. If you just installed, reload in a moment.</p>"}
<h2>One secret is yours</h2>
<p>Add <code>CLAUDE_CODE_OAUTH_TOKEN</code> (from <code>claude setup-token</code>) or <code>ANTHROPIC_API_KEY</code> as a secret in the repository’s Settings → Secrets and variables → Actions. Feanor never sees it. Do this once, after merging the pull request.</p>`);
}

async function link(env: Env, s: SetupSession, form: FormData): Promise<Response> {
	const teams = s.org ? await teamsOf(env, s.org) : null;
	if (!teams) return html("<p>Add the Linear app first.</p>", 400);
	if (!s.org) return html("<p>Add the Linear app first.</p>", 400);
	const team = String(form.get("team") ?? "");
	const project = String(form.get("project") ?? "");
	const repo = String(form.get("repo") ?? "").toLowerCase();
	// The page posts a scope index so the form needs no JavaScript; tests and scripts may post ids.
	let t = team, p = project;
	if (form.get("scope") !== null) {
		const scopes = teams.flatMap((x) => [{ t: x.id, p: "" }, ...x.projects.nodes.map((y) => ({ t: x.id, p: y.id }))]);
		const c = scopes[Number(form.get("scope"))];
		if (!c) return html("<p>Unknown team or project.</p>", 400);
		({ t, p } = { t: c.t, p: c.p });
	}
	const team_ = teams.find((x) => x.id === t);
	if (!team_ || (p && !team_.projects.nodes.some((y) => y.id === p))) return html("<p>Unknown team or project.</p>", 400);
	if (!(await reposOf(env, s.inst ?? [])).includes(repo)) return html("<p>The GitHub App is not installed on that repository.</p>", 400);
	await env.DB.prepare(
		`INSERT INTO links (linear_org_id, linear_team_id, linear_project_id, repo) VALUES (?1,?2,?3,?4)
		 ON CONFLICT(linear_org_id, linear_team_id, linear_project_id) DO UPDATE SET repo = ?4`,
	).bind(s.org, t, p, repo).run();
	return redirect("/setup");
}

// ---------- template pull request ----------

async function template(env: Env, s: SetupSession, form: FormData): Promise<Response> {
	const repo = String(form.get("repo") ?? "").toLowerCase();
	const linked = s.org && (await rows(env, AnyRow, "SELECT 1 FROM links WHERE linear_org_id = ? AND repo = ?", s.org, repo)).length;
	if (!linked || !(await reposOf(env, s.inst ?? [])).includes(repo)) return html("<p>Link that repository first.</p>", 400);
	try {
		// No relay URL: a caller pinned to a tag without the relay-url input would fail to start.
		const url = (await openTemplatePr(env, repo))?.url;
		if (!url) return html(`<p>${esc(repo)} already has the caller workflow and <code>.factory/factory.yaml</code>, so no pull request was opened. Nothing was changed.</p><p><a href="/setup">Back</a></p>`);
		return redirect(`/setup?pr=${encodeURIComponent(url)}`);
	} catch (e) {
		console.log(`template pr ${repo}: ${errorText(e)}`);
		return html(`<p>Could not open the pull request: ${esc(errorText(e))}</p><p><a href="/setup">Back</a></p>`, 502);
	}
}
