// `POST /runner/*` (hosted mode): the runner reports stage output here with a
// GitHub Actions OIDC token. The token is verified against GitHub's JWKS and
// its `repository` claim picks the Linear agent session to post to; the repo
// holds no Linear credential.
//
//   /runner/message   {issue, text, thread?}   a comment on the task's Linear issue
//   /runner/activity  {issue, type, body}      an activity in the task's agent session
//   /runner/state     {issue, stage, status}   a progress thought in the session
//   /runner/sub-issues {issue, spec?, steps}   one sub-issue per step under the parent, each blocked by the one before
//   /runner/token     {}                       a short-lived GitHub App installation token for the calling repository only
//   GET /runner/attachment?url=<Linear upload URL>   the file, fetched with the workspace's app token
import { agentConfig, installationToken } from "./config.js";
import { gql, postActivity } from "./linear-agent.js";
import { handleSubIssues } from "./sub-issues.js";

const ISSUER = "https://token.actions.githubusercontent.com";
const JWKS_URL = `${ISSUER}/.well-known/jwks`;
const TYPES = ["thought", "elicitation", "response", "error"];
const text = (s, status = 200) => new Response(s, { status });

let jwks = { keys: [], at: 0 };
async function jwk(kid, now) {
	if (now - jwks.at > 3_600_000 || !jwks.keys.some((k) => k.kid === kid)) {
		// Refetch on an unknown kid, but not more than once a minute.
		if (now - jwks.at > 60_000 || jwks.keys.length === 0) {
			const r = await fetch(JWKS_URL);
			if (!r.ok) throw new Error(`JWKS fetch: ${r.status}`);
			jwks = { keys: (await r.json()).keys ?? [], at: now };
		}
	}
	return jwks.keys.find((k) => k.kid === kid);
}

const part = (s) => JSON.parse(Buffer.from(s, "base64url").toString());

/** Verifies an Actions OIDC token for `audience`; returns its claims, or null. */
export async function verifyOidc(token, audience, now = Date.now()) {
	try {
		const [h, p, s, extra] = String(token).split(".");
		if (!h || !p || !s || extra !== undefined) return null;
		const header = part(h);
		if (header.alg !== "RS256") return null;
		const key = await jwk(header.kid, now);
		if (!key) return null;
		const pub = await crypto.subtle.importKey("jwk", { ...key, alg: "RS256" }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
		const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pub, Buffer.from(s, "base64url"), new TextEncoder().encode(`${h}.${p}`));
		if (!ok) return null;
		const c = part(p);
		const sec = now / 1000;
		if (c.iss !== ISSUER || c.aud !== audience) return null;
		if (typeof c.exp !== "number" || c.exp <= sec || (c.nbf && c.nbf > sec + 60)) return null;
		if (typeof c.repository !== "string") return null;
		return c;
	} catch {
		return null;
	}
}

/** The Linear workspace a repo is linked to, else the only workspace there is. */
async function workspaceFor(env, repo) {
	const link = await env.DB.prepare("SELECT linear_org_id FROM links WHERE repo = ?").bind(repo).first();
	if (link) return link.linear_org_id;
	const all = await env.DB.prepare("SELECT linear_org_id FROM workspaces LIMIT 2").all?.();
	return all?.results?.length === 1 ? all.results[0].linear_org_id : null;
}

const UPLOADS = "https://uploads.linear.app/";
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

async function handleAttachment(request, env, repo) {
	const url = new URL(request.url).searchParams.get("url") ?? "";
	let u;
	try {
		u = new URL(url);
	} catch {
		return text("bad request", 400);
	}
	if (!url.startsWith(UPLOADS) || u.origin !== "https://uploads.linear.app" || u.username || u.password)
		return text("only Linear upload URLs are fetched", 400);
	const link = await env.DB.prepare("SELECT linear_org_id FROM links WHERE repo = ?").bind(repo).first();
	const cfg = link && (await agentConfig(env, link.linear_org_id));
	if (!cfg?.appToken) return text("repository is not linked to a Linear workspace", 403);
	let r;
	try {
		r = await fetch(u, { headers: { Authorization: `Bearer ${cfg.appToken}` } });
	} catch (e) {
		console.log(`runner attachment ${repo}: ${e.message}`);
		return text("linear fetch failed", 502);
	}
	if (!r.ok) return text(`linear returned ${r.status}`, r.status === 404 ? 404 : 502);
	const declared = Number(r.headers.get("content-length"));
	if (declared > MAX_ATTACHMENT_BYTES) {
		await r.body?.cancel();
		return text("attachment too large", 413);
	}
	// Without a declared length, stop the stream once it passes the cap.
	let seen = 0;
	const cap = new TransformStream({
		transform(chunk, ctl) {
			seen += chunk.byteLength;
			if (seen > MAX_ATTACHMENT_BYTES) ctl.error(new Error("attachment too large"));
			else ctl.enqueue(chunk);
		},
	});
	return new Response(r.body.pipeThrough(cap), {
		headers: { "content-type": r.headers.get("content-type") ?? "application/octet-stream" },
	});
}

export async function handleRunner(request, env, body) {
	const route = new URL(request.url).pathname.replace(/^\/runner\//, "");
	if (route === "attachment") {
		if (request.method !== "GET") return text("method not allowed", 405);
		const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
		const claims = bearer && (await verifyOidc(bearer, new URL(request.url).origin));
		if (!claims) return text("unauthorized", 401);
		return handleAttachment(request, env, claims.repository.toLowerCase());
	}
	if (route === "sub-issues") {
		if (request.method !== "POST") return text("method not allowed", 405);
		const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
		const claims = bearer && (await verifyOidc(bearer, new URL(request.url).origin));
		if (!claims) return text("unauthorized", 401);
		return handleSubIssues(env, claims.repository.toLowerCase(), body);
	}
	if (route === "token") {
		if (request.method !== "POST") return text("method not allowed", 405);
		const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
		const claims = bearer && (await verifyOidc(bearer, new URL(request.url).origin));
		if (!claims) return text("unauthorized", 401);
		const repo = claims.repository.toLowerCase();
		try {
			// Scoped to the token's own repository; never logged.
			return Response.json({ token: await installationToken(env, repo) }, { headers: { "cache-control": "no-store" } });
		} catch (e) {
			console.log(`runner token ${repo}: ${e.message}`);
			return text("no installation token for this repository", 404);
		}
	}
	if (!["message", "activity", "state"].includes(route)) return text("not found", 404);
	const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
	const claims = bearer && (await verifyOidc(bearer, new URL(request.url).origin));
	if (!claims) return text("unauthorized", 401);
	const repo = claims.repository.toLowerCase();

	let p;
	try {
		p = JSON.parse(body);
	} catch {
		return text("bad request", 400);
	}
	const issue = Number(p.issue);
	// The token's repository decides the session: a task in another repo is not found.
	const session = issue
		? await env.DB.prepare("SELECT linear_issue_id, agent_session_id FROM sessions WHERE repo = ? AND tracking_issue = ?").bind(repo, issue).first()
		: null;
	if (!session) return text("no session for this repository and issue", 404);
	const cfg = await agentConfig(env, await workspaceFor(env, repo));
	if (!cfg?.appToken) return text("repository is not linked to a Linear workspace", 404);

	try {
		if (route === "message") {
			if (typeof p.text !== "string" || !p.text) return text("bad request", 400);
			await gql(cfg.appToken, "mutation($i:CommentCreateInput!){commentCreate(input:$i){success}}", {
				i: { issueId: session.linear_issue_id, body: p.text.slice(0, 60000), ...(p.thread && { parentId: String(p.thread) }) },
			});
			return text("ok");
		}
		if (!session.agent_session_id) return text("no agent session", 404);
		if (route === "activity") {
			if (!TYPES.includes(p.type) || typeof p.body !== "string") return text("bad request", 400);
			await postActivity(cfg.appToken, session.agent_session_id, { type: p.type, body: p.body.slice(0, 9500) });
		} else {
			const stage = String(p.stage ?? "").slice(0, 60);
			if (!stage) return text("bad request", 400);
			await postActivity(cfg.appToken, session.agent_session_id, { type: "thought", body: `Running \`${stage}\`…` });
		}
		return text("ok");
	} catch (e) {
		console.log(`runner ${route} ${repo}#${issue}: ${e.message}`);
		return text("linear post failed", 502);
	}
}
