// The setup page (hosted mode): after both installs, link a Linear team/project
// to a repository, and open a pull request that adds `.factory/` and the
// workflow from a template. The control plane stores only links and credentials.
//
//   GET  /install/github        → GitHub App install, or its callback (verifies the user)
//   GET  /signin/github         → "Sign in with GitHub": the App's user authorization (shared with the console)
//   GET  /setup                 → the page
//   POST /setup/link            → one repo per team/project (upsert)
//   POST /setup/template        → template pull request on a linked repo
import { createHmac, timingSafeEqual } from "node:crypto";
import { gql } from "./linear-agent.js";
import { agentConfig, githubAuth } from "./config.js";

const COOKIE = "feanor_session";
const MAX_AGE = 60 * 60 * 24 * 7;
const SIGNIN = "feanor_signin";
const GH = { Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const html = (body, status = 200, headers = {}) =>
	new Response(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Feanor setup</title>
<style>body{font:16px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem}select,button{font:inherit;padding:.3rem}li{margin:.4rem 0}code{background:#eee;padding:0 .25rem}</style>${body}`, {
		status,
		headers: { "Content-Type": "text/html; charset=utf-8", ...headers },
	});

// ---------- session: a signed cookie naming the Linear org and verified installations ----------

const sign = (env, payload) => createHmac("sha256", env.TOKEN_ENCRYPTION_KEY).update(payload).digest("base64url");

export function sessionCookie(env, session, now = Date.now()) {
	const payload = Buffer.from(JSON.stringify({ ...session, exp: now + MAX_AGE * 1000 })).toString("base64url");
	return `${COOKIE}=${payload}.${sign(env, payload)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${MAX_AGE}`;
}

export function readSession(env, request, now = Date.now()) {
	const raw = /feanor_session=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
	if (!raw || !env.TOKEN_ENCRYPTION_KEY) return null;
	const [payload, sig] = raw.split(".");
	const expected = Buffer.from(sign(env, payload ?? ""));
	const actual = Buffer.from(sig ?? "");
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
	const s = JSON.parse(Buffer.from(payload, "base64url").toString());
	return s.exp > now ? s : null;
}

const redirect = (to, ...cookies) => {
	const h = new Headers({ Location: to });
	for (const c of cookies) if (c) h.append("Set-Cookie", c);
	return new Response(null, { status: 302, headers: h });
};

// ---------- sign in with GitHub, and the GitHub App install callback ----------

/** A same-origin path to return to after signing in; anything else becomes /setup. */
export const safeNext = (n) => (typeof n === "string" && /^\/(?![/\\])/.test(n) ? n : "/setup");

/**
 * Starts "Sign in with GitHub": the App's own user authorization, with no settings page.
 * Shared by /setup and the console. `state` lives in a short-lived cookie, with where to return to.
 */
export function handleSignin(request, env) {
	const url = new URL(request.url);
	if (!env.GITHUB_APP_CLIENT_ID) return html("<p>GITHUB_APP_CLIENT_ID is not set.</p>", 500);
	const state = crypto.randomUUID();
	const next = safeNext(url.searchParams.get("next"));
	const q = new URLSearchParams({ client_id: env.GITHUB_APP_CLIENT_ID, redirect_uri: `${url.origin}/install/github`, state });
	return redirect(
		`https://github.com/login/oauth/authorize?${q}`,
		`${SIGNIN}=${state}:${encodeURIComponent(next)}; HttpOnly; Secure; SameSite=Lax; Path=/install/github; Max-Age=600`,
	);
}

/** The ids of the user's GitHub App installations, or an error page. */
async function userInstallations(env, code, redirectUri) {
	const t = await fetch("https://github.com/login/oauth/access_token", {
		method: "POST",
		headers: { ...GH, "Content-Type": "application/json" },
		body: JSON.stringify({ client_id: env.GITHUB_APP_CLIENT_ID, client_secret: env.GITHUB_APP_CLIENT_SECRET, code, redirect_uri: redirectUri }),
	}).then((r) => r.json()).catch(() => ({}));
	if (!t.access_token) return { error: html("<p>GitHub rejected the code. <a href=\"/signin/github\">Sign in with GitHub</a> again.</p>", 400) };
	const list = await fetch("https://api.github.com/user/installations", {
		headers: { ...GH, Authorization: `Bearer ${t.access_token}` },
	}).then((r) => (r.ok ? r.json() : { installations: [] })).catch(() => ({ installations: [] }));
	return { ids: (list.installations ?? []).map((i) => i.id) };
}

export async function handleGithubInstall(request, env) {
	const url = new URL(request.url);
	const id = Number(url.searchParams.get("installation_id"));
	const code = url.searchParams.get("code");
	if (!id && !code) {
		if (url.searchParams.get("setup_action") === "request")
			return html("<p>The install needs approval from an owner of the account. Come back when it is approved.</p>");
		if (!env.GITHUB_APP_SLUG) return html("<p>GITHUB_APP_SLUG is not set.</p>", 500);
		return redirect(`https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`);
	}
	// Anyone can forge this URL: GitHub's user authorization proves the user can see the installation.
	if (!code || !env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET)
		return html("<p>Could not verify the install. Enable “Request user authorization (OAuth) during installation” on the GitHub App.</p>", 400);
	const s = readSession(env, request) ?? {};
	let next = "/setup";
	let inst;
	if (id) {
		const r = await userInstallations(env, code);
		if (r.error) return r.error;
		if (!r.ids.includes(id)) return html("<p>That installation is not yours.</p>", 403);
		inst = [id];
	} else {
		// Sign-in: no installation_id. The state cookie proves this browser started it.
		const raw = /feanor_signin=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? "";
		const [state, enc] = [raw.slice(0, raw.indexOf(":")), raw.slice(raw.indexOf(":") + 1)];
		if (!raw.includes(":") || !state || state !== url.searchParams.get("state"))
			return html("<p>Bad sign-in request. <a href=\"/signin/github\">Sign in with GitHub</a> again.</p>", 400);
		next = safeNext(decodeURIComponent(enc));
		const r = await userInstallations(env, code, `${url.origin}/install/github`);
		if (r.error) return r.error;
		inst = (await all(env, "SELECT DISTINCT github_installation_id AS id FROM installations")).map((x) => x.id).filter((x) => r.ids.includes(x));
		if (!inst.length)
			return html(`<h1>No access</h1><p>You are signed in to GitHub, but you can't see any installation of the Feanor GitHub App${env.GITHUB_APP_SLUG ? ` (<a href="/install/github">install it</a>)` : ""}. Ask an owner of the account where it is installed.</p>`, 403);
	}
	return redirect(next, sessionCookie(env, { org: s.org, inst: [...new Set([...(s.inst ?? []), ...inst])] }), id ? undefined : `${SIGNIN}=; Path=/install/github; Max-Age=0`);
}

// ---------- the page ----------

const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results ?? [];

async function teamsOf(env, org) {
	const cfg = await agentConfig(env, org);
	if (!cfg) return null;
	const d = await gql(cfg.appToken, "{ teams { nodes { id name key projects { nodes { id name } } } } }");
	return d.teams.nodes;
}

const reposOf = async (env, inst) =>
	(await Promise.all(inst.map((i) => all(env, "SELECT repo FROM installations WHERE github_installation_id = ?", i))))
		.flat().map((r) => r.repo).sort();

export async function handleSetup(request, env) {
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
async function signedOut(request, env) {
	const expired = /feanor_session=/.test(request.headers.get("cookie") ?? "");
	const installed = (await all(env, "SELECT 1 FROM installations LIMIT 1")).length > 0;
	return html(`<h1>Set up Feanor</h1>${expired ? "<p>Your session has expired. Sign in again to continue.</p>" : ""}
<p><a href="/install/linear">1. Add to Linear</a></p>
<p>${installed ? `<a href="/signin/github">2. Sign in with GitHub</a>` : `<a href="/install/github">2. Install the GitHub App</a>`}</p>`);
}

async function page(env, s, url) {
	const repos = await reposOf(env, s.inst ?? []);
	const teams = s.org ? await teamsOf(env, s.org).catch(() => null) : null;
	const links = s.org ? await all(env, "SELECT * FROM links WHERE linear_org_id = ? ORDER BY linear_team_id, linear_project_id", s.org) : [];
	const scopes = (teams ?? []).flatMap((t) => [
		{ team: t.id, project: "", name: `${t.name} (whole team)` },
		...t.projects.nodes.map((p) => ({ team: t.id, project: p.id, name: `${t.name} / ${p.name}` })),
	]);
	const nameOf = (l) => scopes.find((c) => c.team === l.linear_team_id && c.project === l.linear_project_id)?.name ?? `${l.linear_team_id} ${l.linear_project_id}`.trim();
	const notice = url.searchParams.get("pr")
		? `<p><strong>Pull request opened:</strong> <a href="${esc(url.searchParams.get("pr"))}">${esc(url.searchParams.get("pr"))}</a></p>` : "";
	const installed = s.inst?.length || (await all(env, "SELECT 1 FROM installations LIMIT 1")).length > 0;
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

async function link(env, s, form) {
	const teams = s.org ? await teamsOf(env, s.org) : null;
	if (!teams) return html("<p>Add the Linear app first.</p>", 400);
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

// Setup writes two files: the caller and a starter factory.yaml. Everything else comes
// from Feanor at the version the caller pins. Keys are the target paths.
export const SETUP_FILES = {
	".github/workflows/factory.yml": ".factory/templates/factory-caller.yml",
	".factory/factory.yaml": ".factory/templates/factory.yaml",
};

async function template(env, s, form) {
	const repo = String(form.get("repo") ?? "").toLowerCase();
	const linked = s.org && (await all(env, "SELECT 1 FROM links WHERE linear_org_id = ? AND repo = ?", s.org, repo)).length;
	if (!linked || !(await reposOf(env, s.inst ?? [])).includes(repo)) return html("<p>Link that repository first.</p>", 400);
	try {
		const url = await openTemplatePr(env, repo);
		if (!url) return html(`<p>${esc(repo)} already has the caller workflow and <code>.factory/factory.yaml</code>, so no pull request was opened. Nothing was changed.</p><p><a href="/setup">Back</a></p>`);
		return redirect(`/setup?pr=${encodeURIComponent(url)}`);
	} catch (e) {
		console.log(`template pr ${repo}: ${e.message}`);
		return html(`<p>Could not open the pull request: ${esc(e.message)}</p><p><a href="/setup">Back</a></p>`, 502);
	}
}

/**
 * Opens a pull request on `repo` adding the caller workflow and a starter `.factory/factory.yaml`.
 * Skips any path already on the default branch and never overwrites. Returns its URL, or null
 * when both already exist.
 */
export async function openTemplatePr(env, repo) {
	const tpl = env.TEMPLATE_REPO || "Jopgood/feanor";
	const ref = env.TEMPLATE_REF || "main";
	// Signed-in reads: GitHub allows 60 anonymous API calls an hour per IP, and Workers share IPs.
	// Use TEMPLATE_TOKEN, else the App's token when it's installed on the template repo.
	const readToken = env.TEMPLATE_TOKEN || (await githubAuth(env, tpl).then((a) => a.token, () => null));
	const read = { ...GH, ...(readToken ? { Authorization: `Bearer ${readToken}` } : {}) };
	const get = async (u, h) => {
		const r = await fetch(u, { headers: h });
		if (!r.ok) throw new Error(`${u}: ${r.status}`);
		return r.json();
	};

	const { token } = await githubAuth(env, repo);
	const h = { ...GH, Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
	const api = `https://api.github.com/repos/${repo}`;
	const send = async (path, body) => {
		const r = await fetch(`${api}${path}`, { method: "POST", headers: h, body: JSON.stringify(body) });
		if (!r.ok) throw new Error(`${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
		return r.json();
	};
	const info = await get(api, h);
	const base = await get(`${api}/git/ref/heads/${info.default_branch}`, h);
	const commit = await get(`${api}/git/commits/${base.object.sha}`, h);

	// What the default branch already has under .factory/ and for the caller: those paths are skipped.
	const existing = new Set((await get(`${api}/git/trees/${commit.tree.sha}?recursive=1`, h)).tree.map((e) => e.path));
	const missing = Object.keys(SETUP_FILES).filter((p) => !existing.has(p));
	if (!missing.length) return null;

	const tree = await get(`https://api.github.com/repos/${tpl}/git/trees/${ref}?recursive=1`, read);
	const entries = await Promise.all(missing.map(async (path) => {
		const src = tree.tree.find((e) => e.type === "blob" && e.path === SETUP_FILES[path]);
		if (!src) throw new Error(`${tpl} has no ${SETUP_FILES[path]} at ${ref}`);
		const b = await get(`https://api.github.com/repos/${tpl}/git/blobs/${src.sha}`, read);
		let content = Buffer.from(b.content, "base64").toString("utf8");
		if (path === ".factory/factory.yaml") content = pointAt(content, repo);
		return { path, mode: "100644", type: "blob", content };
	}));

	const branch = `feanor/setup-${Date.now().toString(36)}`;
	const newTree = await send("/git/trees", { base_tree: commit.tree.sha, tree: entries });
	const made = await send("/git/commits", { message: "Add the Feanor factory", tree: newTree.sha, parents: [base.object.sha] });
	await send("/git/refs", { ref: `refs/heads/${branch}`, sha: made.sha });
	const pr = await send("/pulls", {
		title: "Add the Feanor factory",
		head: branch,
		base: info.default_branch,
		body: `Adds ${entries.map((e) => "`" + e.path + "`").join(" and ")}. Nothing else changes, and existing files are never overwritten. The workflow calls Feanor's factory at a version tag, so upgrades need no change here.\n\nAfter merging, add \`CLAUDE_CODE_OAUTH_TOKEN\` or \`ANTHROPIC_API_KEY\` as an Actions secret, then mention Feanor on a Linear issue.`,
	});
	return pr.html_url;
}

/** Points the template blueprint's `repositories` at the target repo. */
export function pointAt(yaml, repo) {
	const [owner, name] = repo.split("/");
	return yaml.replace(/^repositories:\n(?:  .*\n)+/m, `repositories:\n  - owner: ${owner}\n    name: ${name}\n`);
}

