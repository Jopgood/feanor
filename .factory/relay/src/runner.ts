// `POST /runner/*` (hosted mode): the runner reports stage output here with a
// GitHub Actions OIDC token. The token is verified against GitHub's JWKS and
// its `repository` claim picks the task to post to; the repo holds no
// integration's credential. What a route says goes to the task's origin through
// its integration (src/integrations/index.ts).
//
//   /runner/message   {issue, text, thread?}   a comment on the task's item in its origin (a Linear issue)
//   /runner/activity  {issue, type, body, options?}  a message in the task's conversation there (an agent session)
//   /runner/activity  {issue, kind, …}       one activity-log row about the run (runner-activity.ts)
//   GET /runner/activity?issue=<tracking issue>   the task's recent activity rows (runner-activity.ts)
//   /runner/state     {issue, stage, status}   a progress note in it
//   /runner/steps     {issue, spec?, steps}    the task's delivery steps: a tracking issue each, mirrored in its origin (step-tasks.ts)
//   /runner/sub-issues {integration, issue, spec?, steps}   only the mirrors, for a runner from before POST /runner/steps
//   /runner/event     {issue, kind, pr?}       tells the repository's output connections (outputs.ts)
//   /runner/token     {}                       a short-lived GitHub App installation token for the calling repository only
//   GET /runner/attachment?integration=<name>&url=<URL>   a file the origin holds, fetched with its token (`attachment`)
//   GET /runner/issue?integration=<name>&id=<item id>   the item the task was asked on, now: title, description, status, latest comments (`reread`)
//   /runner/trace     StepRecord               one finished run of a stage, stored in D1 (steps.ts)
//   GET /runner/steps?issue=<tracking issue>   the task's step records and budget raise (steps.ts)
//   /runner/spans     TraceSpans               one stage run's trace, stored in D1 (traces.ts)
//   PUT /runner/transcript?trace=<id>   that trace's gzipped transcript, streamed to R2 (traces.ts)
//   /runner/reviews   ReviewUpload             one review of a pull request and its findings, stored in D1 (reviews.ts)
//   GET /runner/reviews?pr=<n>&issue=<tracking issue>   the pull request's last reviewed commit and the task's reviews (reviews.ts)
//   /runner/outcomes  OutcomesUpload           what happened to a pull request's findings, stored in D1 (feedback.ts)
//   /runner/feedback  FeedbackUpload           people's comments on a pull request, and what runs did about them (feedback.ts)
//   GET /runner/feedback?pr=<n>   the pull request's findings with their outcomes, and its unanswered comments (feedback.ts)
//   /runner/budget    {issue, budget_usd}      the requester's raise of the task's budget, stored in D1 (steps.ts)
//
// Every route takes only a token from Feanor's own workflow: a `job_workflow_ref` of
// `<FEANOR_WORKFLOW_REPO>/.github/workflows/factory.yml@<any ref>`, run for one of the events the
// caller template runs on. A valid token from any other workflow gets 403; a missing or bad one 401.
import { selectOptions } from "../../runner/activity.ts";
import { parse, SchemaError } from "../../runner/schemas/parse.ts";
import { githubClient } from "./api.ts";
import { parseBody } from "./body.ts";
import { installationToken } from "./config.ts";
import { AccessError, runAccess } from "./data/access.ts";
import { originOf, originOfRef } from "./data/origins.ts";
import { StatusError } from "./errors.ts";
import { handleFeedback, handleFeedbackRead, handleOutcomes } from "./feedback.ts";
import { integrations } from "./integrations/index.ts";
import { handleRunnerActivity, handleRunnerLog } from "./runner-activity.ts";
import { errorData, logIn, withIds } from "./log.ts";
import { announce } from "./outputs.ts";
import { handleReview, handleReviews } from "./reviews.ts";
import { OriginIntegration, RunnerActivity, RunnerBody, RunnerEvent, RunnerMessage, RunnerState, StepsBody, SubIssuesBody } from "./schemas/runner.ts";
import { JwtHeader, Jwks, OidcClaims } from "./schemas/runner-token.ts";
import type { Jwk } from "./schemas/runner-token.ts";
import { createSteps } from "./step-tasks.ts";
import { handleBudget, handleSteps, handleTrace } from "./steps.ts";
import { pullNumber } from "./task-pr.ts";
import { handleSpans, handleTranscript } from "./traces.ts";
import type { RunAccess } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { Env } from "./types/env.ts";
import type { CallContext, Integration, Origin, OutboundMessage } from "./types/integration.ts";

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

/** A posted body as JSON, or a 400. */
function jsonOf(body: string): unknown {
	try {
		return JSON.parse(body);
	} catch {
		throw new StatusError(400, "bad request");
	}
}

// ---------- the task's integration ----------

/** The integration a call names, and an origin in the calling repository for its item `ref`: the task's own when it started one. Or a 403. */
async function namedOrigin(env: Env, access: RunAccess, name: string, ref: string | null): Promise<{ integration: Integration; origin: Origin }> {
	const integration = integrations(env).get(name);
	if (!integration) throw new StatusError(403, `${name} is not set up on this relay`);
	const known = ref === null ? null : await originOfRef(access, env.DB, name, ref);
	return { integration, origin: known ?? { integration: name, repo: access.repo, issue: null, ref, session: null, thread: null } };
}

/** The `integration` a read's query names. */
const integrationOf = (query: URLSearchParams): string => parseBody(OriginIntegration, query.get("integration") ?? undefined, "runner integration");

async function handleAttachment(request: Request, call: CallContext, access: RunAccess): Promise<Response> {
	const query = new URL(request.url).searchParams;
	const { integration, origin } = await namedOrigin(call.env, access, integrationOf(query), null);
	return (await integration.attachment?.(call, origin, query.get("url") ?? "")) ?? text("not found", 404);
}

async function handleIssue(request: Request, call: CallContext, access: RunAccess): Promise<Response> {
	const query = new URL(request.url).searchParams;
	const id = query.get("id")?.trim() ?? "";
	if (!id || id.length > 100) return text("bad request", 400);
	const { integration, origin } = await namedOrigin(call.env, access, integrationOf(query), id);
	const found = await integration.reread?.(call, origin);
	return found ? Response.json(found, { headers: { "cache-control": "no-store" } }) : text("not found", 404);
}

async function handleSubIssues(call: CallContext, access: RunAccess, body: string): Promise<Response> {
	const p = parseBody(SubIssuesBody, jsonOf(body), "runner sub-issues");
	const { integration, origin } = await namedOrigin(call.env, access, p.integration, p.issue);
	const steps = p.steps.map(({ title, description }) => ({ title, description, spec: p.spec }));
	const created = await integration.mirrorSteps?.(call, origin, steps);
	return created ? Response.json(created.map(({ ref: _, ...step }) => step)) : text("not found", 404);
}

async function handleCreateSteps(request: Request, call: CallContext, repo: string, body: string): Promise<Response> {
	const p = parseBody(StepsBody, jsonOf(body), "runner steps");
	let token: string;
	try {
		token = await installationToken(call.env, call.access, repo);
	} catch (e) {
		logIn(call.env, call.scope, { kind: "error", level: "error", outcome: "failed", message: `No installation token for ${repo}`, data: errorData("runner steps", e) });
		return text("no installation token for this repository", 404);
	}
	const at = new URL(request.url).origin;
	return Response.json(await createSteps({ ...call, scope: withIds(call.scope, { issue: p.issue }) }, githubClient(token), repo, p, at));
}

/** Answers at once: the connections are told after, and one that can't be is only logged. */
async function handleEvent(call: CallContext, repo: string, body: string): Promise<Response> {
	const p = parseBody(RunnerEvent, jsonOf(body), "runner event");
	const pr = pullNumber(p.pr, repo) === null ? null : (p.pr ?? null);
	const told = announce(call, repo, p.issue, p.kind, pr);
	if (call.scope.ctx) call.scope.ctx.waitUntil(told);
	else await told;
	return text("ok");
}

/** What a `message`, `activity` or `state` body tells the origin. */
function messageOf(route: string, json: unknown): OutboundMessage {
	if (route === "message") {
		const p = parseBody(RunnerMessage, json, "runner message");
		return { kind: "comment", text: p.text, ...(p.thread ? { thread: String(p.thread) } : {}) };
	}
	if (route === "activity") {
		const p = parseBody(RunnerActivity, json, "runner activity");
		if (p.type === "elicitation") return { kind: "question", text: p.body, options: selectOptions(p.options) };
		return { kind: KINDS[p.type], text: p.body };
	}
	const stage = String(parseBody(RunnerState, json, "runner state").stage ?? "").slice(0, 60);
	if (!stage) throw new StatusError(400, "bad request");
	return { kind: "progress", text: `Running \`${stage}\`…` };
}
const KINDS = { thought: "progress", response: "result", error: "error" } as const;

/** The events the factory's caller workflow runs on (templates/factory-caller.yml). */
const FACTORY_EVENTS = new Set(["issues", "issue_comment", "repository_dispatch", "workflow_dispatch"]);

/** Whether a verified token's job runs Feanor's own workflow, for an event the factory runs on. */
export function isFactoryWorkflow(claims: OidcClaims, env: Env): boolean {
	const prefix = `${env.FEANOR_WORKFLOW_REPO || "Jopgood/feanor"}/.github/workflows/factory.yml@`.toLowerCase();
	const ref = claims.job_workflow_ref?.toLowerCase() ?? "";
	return ref.startsWith(prefix) && ref.length > prefix.length && FACTORY_EVENTS.has(claims.event_name ?? "");
}

/**
 * The `run` access of a request's verified OIDC token: its repository, lowercased, and its Actions
 * run. Else the response refusing it: 401 without a valid token, 403 for a valid token from any
 * workflow but Feanor's.
 */
async function callerAccess(request: Request, env: Env, scope: LogScope): Promise<RunAccess | Response> {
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
	return runAccess({ repo: claims.repository, runId: claims.run_id === undefined ? null : String(claims.run_id) });
}

/** The method each read or write route takes; `message`, `activity`, `state`, `steps`, `reviews` and `feedback` are posts too, and all but the first and third are also reads. */
const METHODS: Record<string, string> = { attachment: "GET", issue: "GET", trace: "POST", spans: "POST", transcript: "PUT", budget: "POST", outcomes: "POST", "sub-issues": "POST", event: "POST", token: "POST" };

/**
 * Every `/runner` route. The token's `run` access is built once, here, and each route reads and
 * writes only its repository's rows: a row another repository owns is not found.
 */
export async function handleRunner(request: Request, env: Env, body: string, ctx?: ExecutionContext): Promise<Response> {
	try {
		return await runnerRoute(request, env, body, ctx);
	} catch (e) {
		if (e instanceof AccessError) return text("not found", 404);
		// A refusal, from here or from an integration, in its own words.
		if (e instanceof StatusError) return text(e.message, e.status);
		throw e;
	}
}

async function runnerRoute(request: Request, env: Env, body: string, ctx?: ExecutionContext): Promise<Response> {
	const route = new URL(request.url).pathname.replace(/^\/runner\//, "");
	let scope: LogScope = { ctx, source: "runner" };
	const method = METHODS[route];
	const read = ["activity", "feedback", "reviews", "steps"].includes(route) && request.method === "GET";
	if (method === undefined && !read && !["message", "activity", "state", "steps", "reviews", "feedback"].includes(route)) return text("not found", 404);
	if (method !== undefined && request.method !== method) return text("method not allowed", 405);
	const access = await callerAccess(request, env, scope);
	if (access instanceof Response) return access;
	const repo = access.repo;
	if (read && route === "steps") return handleSteps(request, env, access);
	if (read && route === "feedback") return handleFeedbackRead(request, env, access);
	if (read) return route === "reviews" ? handleReviews(request, env, access) : handleRunnerActivity(request, env, access);
	scope = withIds(scope, { repo });
	const call: CallContext = { env, access, scope };
	if (route === "attachment") return handleAttachment(request, call, access);
	if (route === "issue") return handleIssue(request, call, access);
	if (route === "steps") return handleCreateSteps(request, call, repo, body);
	if (route === "event") return handleEvent(call, repo, body);
	if (route === "trace") return handleTrace(env, access, body);
	if (route === "spans") return handleSpans(env, scope, access, body);
	if (route === "transcript") return handleTranscript(request, env, scope, access);
	if (route === "reviews") return handleReview(env, access, body);
	if (route === "outcomes") return handleOutcomes(env, access, jsonOf(body));
	if (route === "feedback") return handleFeedback(env, access, jsonOf(body));
	if (route === "budget") return handleBudget(env, access, body);
	if (route === "sub-issues") return handleSubIssues(call, access, body);
	if (route === "token") {
		try {
			// Scoped to the token's own repository; never logged.
			return Response.json({ token: await installationToken(env, access, repo) }, { headers: { "cache-control": "no-store" } });
		} catch (e) {
			logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: `No installation token for ${repo}`, data: errorData("runner token", e) });
			return text("no installation token for this repository", 404);
		}
	}

	const json = jsonOf(body);
	// A log row has a `kind`; a message for the origin on the same route has a `type`.
	if (route === "activity" && typeof json === "object" && json !== null && "kind" in json) return handleRunnerLog(env, ctx, access, json);
	const issue = Number(parseBody(RunnerBody, json, `runner ${route}`).issue);
	// The token's repository decides the task: one in another repo is not found.
	const origin = issue ? await originOf(access, env.DB, repo, issue) : null;
	if (!origin) return text("no session for this repository and issue", 404);
	const integration = integrations(env).get(origin.integration);
	if (!integration) return text(`${origin.integration} is not set up on this relay`, 404);
	const message = messageOf(route, json);
	scope = withIds(scope, { issue, integration: origin.integration, external_session: origin.session });
	try {
		await integration.post({ env, access, scope }, origin, message);
		return text("ok");
	} catch (e) {
		if (e instanceof StatusError) throw e;
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: `Couldn't post the runner's ${route} to ${integration.displayName}`, data: errorData(`runner ${route}`, e) });
		return text(`${integration.name} post failed`, 502);
	}
}
