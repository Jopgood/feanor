// `POST /runner/*` (hosted mode): the runner reports stage output here with a
// GitHub Actions OIDC token. The token is verified against GitHub's JWKS and
// its `repository` claim picks the Linear agent session to post to; the repo
// holds no Linear credential.
//
//   /runner/message   {issue, text, thread?}   a comment on the task's Linear issue
//   /runner/activity  {issue, type, body, options?}  an activity in the task's agent session
//   /runner/activity  {issue, kind, …}       one activity-log row about the run (runner-activity.ts)
//   GET /runner/activity?issue=<tracking issue>   the task's recent activity rows (runner-activity.ts)
//   /runner/state     {issue, stage, status}   a progress thought in the session
//   /runner/sub-issues {issue, spec?, steps}   one sub-issue per step under the parent, each blocked by the one before
//   /runner/token     {}                       a short-lived GitHub App installation token for the calling repository only
//   GET /runner/attachment?url=<Linear upload URL>   the file, fetched with the workspace's app token
//   GET /runner/issue?id=<Linear issue id>   the task's issue now: title, description, status, latest comments (issue.ts)
//   /runner/trace     StepRecord               one finished run of a stage, stored in D1 (steps.ts)
//   GET /runner/steps?issue=<tracking issue>   the task's step records and budget raise (steps.ts)
//   /runner/budget    {issue, budget_usd}      the requester's raise of the task's budget, stored in D1 (steps.ts)
//
// Every route takes only a token from Feanor's own workflow: a `job_workflow_ref` of
// `<FEANOR_WORKFLOW_REPO>/.github/workflows/factory.yml@<any ref>`, run for one of the events the
// caller template runs on. A valid token from any other workflow gets 403; a missing or bad one 401.
import { selectOptions } from "../../runner/activity.ts";
import { parse, SchemaError } from "../../runner/schemas/parse.ts";
import { BodyError, parseBody } from "./body.ts";
import { agentConfig, installationToken, linkedOrg, workspaceFor } from "./config.ts";
import { first } from "./db.ts";
import { handleIssue } from "./issue.ts";
import { handleRunnerActivity, handleRunnerLog } from "./runner-activity.ts";
import { errorData, logIn, withIds } from "./log.ts";
import { gql, postActivity } from "./linear-agent.ts";
import { AgentSessionRow } from "./schemas/d1.ts";
import { RunnerActivity, RunnerBody, RunnerMessage, RunnerState } from "./schemas/runner.ts";
import { JwtHeader, Jwks, OidcClaims } from "./schemas/runner-token.ts";
import type { Jwk } from "./schemas/runner-token.ts";
import { handleBudget, handleSteps, handleTrace } from "./steps.ts";
import { handleSubIssues } from "./sub-issues.ts";
import type { LogScope } from "./types/activity.ts";
import type { Env } from "./types/env.ts";

const ISSUER = "https://token.actions.githubusercontent.com";
const JWKS_URL = `${ISSUER}/.well-known/jwks`;
const text = (s: string, status = 200) => new Response(s, { status });

let jwks: { keys: Jwk[]; at: number } = { keys: [], at: 0 };
async function jwk(kid: string | undefined, now: number): Promise<Jwk | undefined> {
	if (now - jwks.at > 3_600_000 || !jwks.keys.some((k) => k.kid === kid)) {
		// Refetch on an unknown kid, but not more than once a minute.
		if (now - jwks.at > 60_000 || jwks.keys.length === 0) {
			const r = await fetch(JWKS_URL);
			if (!r.ok) throw new Error(`JWKS fetch: ${r.status}`);
			jwks = { keys: parse(Jwks, await r.json(), "GitHub Actions JWKS").keys ?? [], at: now };
		}
	}
	return jwks.keys.find((k) => k.kid === kid);
}

const part = (s: string): unknown => JSON.parse(Buffer.from(s, "base64url").toString());

/** Verifies an Actions OIDC token for `audience`; returns its claims, or null. */
export async function verifyOidc(
	token: string,
	audience: string,
	now: number = Date.now(),
	onUpstreamError: (e: SchemaError) => void = () => {},
): Promise<OidcClaims | null> {
	try {
		const [h, p, s, extra] = String(token).split(".");
		if (!h || !p || !s || extra !== undefined) return null;
		// A token that doesn't parse is not valid: no detail before authentication.
		const header = JwtHeader.safeParse(part(h));
		if (!header.success || header.data.alg !== "RS256") return null;
		const key = await jwk(header.data.kid, now);
		if (!key) return null;
		const pub = await crypto.subtle.importKey("jwk", { ...key, alg: "RS256" }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
		const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pub, Buffer.from(s, "base64url"), new TextEncoder().encode(`${h}.${p}`));
		if (!ok) return null;
		const claims = OidcClaims.safeParse(part(p));
		if (!claims.success) return null;
		const c = claims.data;
		const sec = now / 1000;
		if (c.iss !== ISSUER || c.aud !== audience) return null;
		if (c.exp <= sec || (c.nbf && c.nbf > sec + 60)) return null;
		return c;
	} catch (e) {
		// A bad JWKS response is GitHub's, not the caller's: logged, and the token is refused.
		if (e instanceof SchemaError) onUpstreamError(e);
		return null;
	}
}

const UPLOADS = "https://uploads.linear.app/";
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

async function handleAttachment(request: Request, env: Env, scope: LogScope, repo: string): Promise<Response> {
	const url = new URL(request.url).searchParams.get("url") ?? "";
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return text("bad request", 400);
	}
	if (!url.startsWith(UPLOADS) || u.origin !== "https://uploads.linear.app" || u.username || u.password)
		return text("only Linear upload URLs are fetched", 400);
	const link = await linkedOrg(env, repo);
	const cfg = link && (await agentConfig(env, link.linear_org_id));
	if (!cfg?.appToken) return text("repository is not linked to a Linear workspace", 403);
	let r: Response;
	try {
		r = await fetch(u, { headers: { Authorization: `Bearer ${cfg.appToken}` } });
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't fetch a Linear attachment for the runner", data: errorData("runner attachment", e) });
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
	const cap = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, ctl) {
			seen += chunk.byteLength;
			if (seen > MAX_ATTACHMENT_BYTES) ctl.error(new Error("attachment too large"));
			else ctl.enqueue(chunk);
		},
	});
	return new Response(r.body?.pipeThrough(cap) ?? null, {
		headers: { "content-type": r.headers.get("content-type") ?? "application/octet-stream" },
	});
}

/** The events the factory's caller workflow runs on (templates/factory-caller.yml). */
const FACTORY_EVENTS = new Set(["issues", "issue_comment", "repository_dispatch", "workflow_dispatch"]);

/** Whether a verified token's job runs Feanor's own workflow, for an event the factory runs on. */
export function isFactoryWorkflow(claims: OidcClaims, env: Env): boolean {
	const prefix = `${env.FEANOR_WORKFLOW_REPO || "Jopgood/feanor"}/.github/workflows/factory.yml@`.toLowerCase();
	const ref = claims.job_workflow_ref?.toLowerCase() ?? "";
	return ref.startsWith(prefix) && ref.length > prefix.length && FACTORY_EVENTS.has(claims.event_name ?? "");
}

/**
 * The repository of a request's verified OIDC token, lowercased; else the response refusing it:
 * 401 without a valid token, 403 for a valid token from any workflow but Feanor's.
 */
async function callerRepo(request: Request, env: Env, scope: LogScope): Promise<string | Response> {
	const caller = await callerRun(request, env, scope);
	return caller instanceof Response ? caller : caller.repo;
}

/** `callerRepo`, with the token's Actions run ID too. */
async function callerRun(request: Request, env: Env, scope: LogScope): Promise<{ repo: string; runId: string | null } | Response> {
	const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
	const claims =
		bearer &&
		(await verifyOidc(bearer, new URL(request.url).origin, Date.now(), (e) =>
			logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "GitHub's Actions JWKS didn't parse", data: errorData("oidc jwks", e) }),
		));
	if (!claims) return text("unauthorized", 401);
	if (!isFactoryWorkflow(claims, env)) {
		// The token is valid, so its claims are GitHub's: the repository, and the workflow by its plain name.
		logIn(env, withIds(scope, { repo: claims.repository }), {
			kind: "error", level: "warn", outcome: "blocked",
			message: `Refused a runner call from a workflow that isn't Feanor's (${claims.repository})`,
			data: { where: "runner auth", error: `${claims.job_workflow_ref ?? "(no job_workflow_ref)"} on ${claims.event_name ?? "(no event)"}`.slice(0, 300) },
		});
		return text("only the Feanor factory workflow may call the relay", 403);
	}
	return { repo: claims.repository.toLowerCase(), runId: claims.run_id === undefined ? null : String(claims.run_id) };
}

export async function handleRunner(request: Request, env: Env, body: string, ctx?: ExecutionContext): Promise<Response> {
	const route = new URL(request.url).pathname.replace(/^\/runner\//, "");
	let scope: LogScope = { ctx, source: "runner" };
	if (route === "attachment") {
		if (request.method !== "GET") return text("method not allowed", 405);
		const repo = await callerRepo(request, env, scope);
		if (repo instanceof Response) return repo;
		scope = withIds(scope, { repo });
		return handleAttachment(request, env, scope, repo);
	}
	if (route === "issue") {
		if (request.method !== "GET") return text("method not allowed", 405);
		const repo = await callerRepo(request, env, scope);
		if (repo instanceof Response) return repo;
		scope = withIds(scope, { repo });
		return handleIssue(request, env, scope, repo);
	}
	if (route === "steps") {
		if (request.method !== "GET") return text("method not allowed", 405);
		const repo = await callerRepo(request, env, scope);
		if (repo instanceof Response) return repo;
		scope = withIds(scope, { repo });
		return handleSteps(request, env, repo);
	}
	if (route === "trace") {
		if (request.method !== "POST") return text("method not allowed", 405);
		const repo = await callerRepo(request, env, scope);
		if (repo instanceof Response) return repo;
		scope = withIds(scope, { repo });
		return handleTrace(env, repo, body);
	}
	if (route === "budget") {
		if (request.method !== "POST") return text("method not allowed", 405);
		const repo = await callerRepo(request, env, scope);
		if (repo instanceof Response) return repo;
		scope = withIds(scope, { repo });
		return handleBudget(env, repo, body);
	}
	if (route === "sub-issues") {
		if (request.method !== "POST") return text("method not allowed", 405);
		const repo = await callerRepo(request, env, scope);
		if (repo instanceof Response) return repo;
		scope = withIds(scope, { repo });
		return handleSubIssues(env, scope, repo, body);
	}
	if (route === "token") {
		if (request.method !== "POST") return text("method not allowed", 405);
		const repo = await callerRepo(request, env, scope);
		if (repo instanceof Response) return repo;
		scope = withIds(scope, { repo });
		try {
			// Scoped to the token's own repository; never logged.
			return Response.json({ token: await installationToken(env, repo) }, { headers: { "cache-control": "no-store" } });
		} catch (e) {
			logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: `No installation token for ${repo}`, data: errorData("runner token", e) });
			return text("no installation token for this repository", 404);
		}
	}
	if (route === "activity" && request.method === "GET") {
		const repo = await callerRepo(request, env, scope);
		if (repo instanceof Response) return repo;
		return handleRunnerActivity(request, env, repo);
	}
	if (!["message", "activity", "state"].includes(route)) return text("not found", 404);
	const caller = await callerRun(request, env, scope);
	if (caller instanceof Response) return caller;
	const { repo } = caller;
	scope = withIds(scope, { repo });

	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return text("bad request", 400);
	}
	// A log row has a `kind`; a Linear agent activity on the same route has a `type`.
	if (route === "activity" && typeof json === "object" && json !== null && "kind" in json) return handleRunnerLog(env, ctx, repo, caller.runId, json);
	const issue = Number(parseBody(RunnerBody, json, `runner ${route}`).issue);
	// The token's repository decides the session: a task in another repo is not found.
	const session = issue
		? await first(
				AgentSessionRow,
				env.DB.prepare("SELECT linear_issue_id, agent_session_id FROM sessions WHERE repo = ? AND tracking_issue = ?").bind(repo, issue),
				"sessions",
			)
		: null;
	if (!session) return text("no session for this repository and issue", 404);
	scope = withIds(scope, { issue, integration: "linear", external_session: session.agent_session_id ?? null });
	const cfg = await agentConfig(env, await workspaceFor(env, repo));
	if (!cfg?.appToken) return text("repository is not linked to a Linear workspace", 404);

	try {
		if (route === "message") {
			const p = parseBody(RunnerMessage, json, "runner message");
			await gql(cfg.appToken, "mutation($i:CommentCreateInput!){commentCreate(input:$i){success}}", {
				i: { issueId: session.linear_issue_id, body: p.text.slice(0, 60000), ...(p.thread && { parentId: String(p.thread) }) },
			});
			return text("ok");
		}
		if (!session.agent_session_id) return text("no agent session", 404);
		if (route === "activity") {
			const p = parseBody(RunnerActivity, json, "runner activity");
			const sessionId = session.agent_session_id;
			const act = { type: p.type, body: p.body.slice(0, 9500) };
			const options = p.type === "elicitation" ? selectOptions(p.options) : [];
			// The question matters more than its choices: if Linear rejects the
			// select signal, it is logged and the question is posted without it.
			await (options.length
				? postActivity(cfg.appToken, sessionId, { ...act, options }).catch((e: unknown) => {
						logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: "Linear refused a question's choices; posted it without them", data: errorData("runner activity options", e) });
						return postActivity(cfg.appToken, sessionId, act);
					})
				: postActivity(cfg.appToken, sessionId, act));
		} else {
			const stage = String(parseBody(RunnerState, json, "runner state").stage ?? "").slice(0, 60);
			if (!stage) return text("bad request", 400);
			await postActivity(cfg.appToken, session.agent_session_id, { type: "thought", body: `Running \`${stage}\`…` });
		}
		return text("ok");
	} catch (e) {
		if (e instanceof BodyError) throw e;
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: `Couldn't post the runner's ${route} to Linear`, data: errorData(`runner ${route}`, e) });
		return text("linear post failed", 502);
	}
}
