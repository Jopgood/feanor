// Feanor relay.
// A Cloudflare Worker that receives signed webhooks and turns them into
// GitHub repository_dispatch events, which start .github/workflows/factory.yml.
//
//   POST /error-monitor  Standard Webhooks alert → `error-monitor`.
//   POST /linear-agent   Linear agent sessions (see linear-agent.ts): answered at once, worked in waitUntil.
//   POST /github        GitHub App webhooks: installs, and pull request reviews → `github-review` (see github-app.ts).
//   POST /runner/*      runner output, authenticated by Actions OIDC (see runner.ts).
//   PUT /runner/transcript  a trace's transcript, streamed to R2 (see traces.ts).
//   GET /runner/attachment|issue|steps|activity   reads for the runner, same authentication.
//   GET /install/linear  "Add to Linear" OAuth install; /install/github the GitHub App's.
//   GET /signin/github   the console's sign-in, then Add a project (see github-install.ts).
//   /console/auth/*      "Sign in with GitHub" for the console (see console-auth.ts).
//   /api/*               The console API, behind that sign-in: see api.ts, and projects.ts for Add a project.
//   cron (every 5 minutes)  The watchdog (see watchdog.ts): flags work that never finished, prunes old activity and traces.
//   GET anything else    The console's static build (console/dist), for a signed-in user;
//                        without a session, a redirect to /console/auth/start.
//
// Bodies are parsed with zod after authentication (body.ts): a webhook body that doesn't
// match its schema gets 400 with the error text. An unauthenticated request still gets 401.
//
// Data access (src/data/): `/api` builds a user's access from the session (api.ts), and `/runner`
// a run's from its OIDC token (runner.ts). The webhooks, the GitHub App install events and the cron
// see every row: this file is the only place outside src/data/ and logging that makes that
// `system` access.
import { createHmac, timingSafeEqual } from "node:crypto";
import { SchemaError } from "../../runner/schemas/parse.ts";
import { runConclusion } from "./actions-run.ts";
import { handleApi } from "./api.ts";
import { handleConsoleAuth, readConsoleSession } from "./console-auth.ts";
import { systemAccess } from "./data/access.ts";
import { sendDispatch } from "./dispatch.ts";
import { handleGithub } from "./github-app.ts";
import { handleAgent, handleInstall } from "./linear-agent.ts";
import { handleRunner } from "./runner.ts";
import { handleGithubInstall, handleSignin } from "./github-install.ts";
import { BodyError, parseBody } from "./body.ts";
import { errorData, log } from "./log.ts";
import { runWatchdog } from "./watchdog.ts";
import { ErrorMonitorAlert } from "./schemas/error-monitor.ts";
import { SignedBody } from "./schemas/linear.ts";
import type { Source } from "./types/activity.ts";
import type { Env } from "./types/env.ts";

const LINEAR_TOLERANCE_MS = 60_000;

// Standard Webhooks (standardwebhooks.com): base64 HMAC-SHA256 of
// `${id}.${timestamp}.${body}`, keyed by the secret after `whsec_`.
export function verifyStandard(
	secret: string,
	id: string | null,
	timestamp: string | null,
	signature: string | null,
	body: string,
	now: number = Date.now(),
): boolean {
	if (!id || !timestamp || !signature) return false;
	if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
	const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
	const expected = Buffer.from(
		createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64"),
	);
	return signature.split(" ").some((s) => {
		const actual = Buffer.from(s.replace(/^v1,/, ""));
		return actual.length === expected.length && timingSafeEqual(actual, expected);
	});
}

export function verifyLinear(secret: string | undefined, signature: string | null, body: string, now: number = Date.now()): boolean {
	if (!secret || !signature) return false;
	const expected = Buffer.from(
		createHmac("sha256", secret).update(body).digest("hex"),
	);
	const actual = Buffer.from(signature);
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
		return false;
	// Signed but without a numeric timestamp: not a delivery we can check, so refused.
	const sent = SignedBody.safeParse(JSON.parse(body));
	return sent.success && Math.abs(now - sent.data.webhookTimestamp) <= LINEAR_TOLERANCE_MS;
}

async function dispatch(env: Env, ctx: ExecutionContext | undefined, event_type: string, client_payload: unknown = {}): Promise<Response> {
	const r = await sendDispatch(env, systemAccess("error monitor"), event_type, client_payload, undefined, { ctx, source: "relay" });
	return new Response(r.ok ? "dispatched" : "dispatch failed", {
		status: r.ok ? 202 : 502,
	});
}

/**
 * The web app manifest and its icons: public, because browsers fetch them without cookies.
 * Nothing in them is private; they make the console installable ("Install", "Add to Home Screen").
 */
export const isPublicAsset = (pathname: string): boolean =>
	pathname === "/manifest.webmanifest" || /^\/icons\/[\w.-]+\.(png|svg)$/.test(pathname);

/**
 * The console's static build (the ASSETS binding), only with a console session, except the manifest
 * and icons. `run_worker_first` is on, so the Worker sees every request; without the binding (tests,
 * no build) GET answers "ok".
 */
export function serveConsole(request: Request, env: Env): Response | Promise<Response> {
	if (!env.ASSETS) return new Response("ok");
	if (isPublicAsset(new URL(request.url).pathname)) return env.ASSETS.fetch(request);
	if (!readConsoleSession(env, request)) {
		const { pathname, search } = new URL(request.url);
		const next = encodeURIComponent(pathname + search);
		return new Response(null, { status: 302, headers: { Location: `/console/auth/start?next=${next}`, "Cache-Control": "no-store" } });
	}
	return env.ASSETS.fetch(request);
}

/** Who sent a webhook, by its route; null for routes that aren't webhooks. */
const WEBHOOKS: Record<string, Source> = { "/linear-agent": "linear", "/github": "github", "/error-monitor": "relay" };
const sourceOf = (pathname: string): Source => WEBHOOKS[pathname] ?? (pathname.startsWith("/runner/") ? "runner" : "relay");

/**
 * A request body that failed its schema gets 400 with the error text; a webhook's is logged as
 * rejected. Any other SchemaError is a bad upstream response that a route didn't handle: it is
 * logged and fails as an uncaught error.
 */
async function answerBodyErrors(request: Request, env: Env, ctx: ExecutionContext | undefined, handle: () => Promise<Response>): Promise<Response> {
	const { pathname } = new URL(request.url);
	try {
		return await handle();
	} catch (e) {
		const source = sourceOf(pathname);
		if (e instanceof BodyError) {
			if (WEBHOOKS[pathname])
				log(env, ctx, { level: "warn", source, kind: "webhook.rejected", outcome: "failed", message: `Rejected a ${source} webhook: its body isn't the event's shape`, data: { reason: "bad body", status: 400 } });
			return new Response(e.message, { status: 400 });
		}
		log(env, ctx, { level: "error", source, kind: "error", outcome: "failed", message: e instanceof SchemaError ? "An upstream answer didn't parse" : "Unexpected error in the relay", data: errorData(pathname.slice(0, 60), e) });
		throw e;
	}
}

/** A webhook whose signature didn't check out: 401, and a `webhook.rejected` row. */
export function badSignature(env: Env, ctx: ExecutionContext | undefined, source: Source): Response {
	log(env, ctx, { level: "warn", source, kind: "webhook.rejected", outcome: "failed", message: `Rejected a ${source} webhook: bad signature`, data: { reason: "bad signature", status: 401 } });
	return new Response("bad signature", { status: 401 });
}

export default {
	// ctx is always given by the runtime; tests that don't need waitUntil leave it out.
	fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
		return answerBodyErrors(request, env, ctx, () => route(request, env, ctx));
	},
	// The cron trigger in wrangler.jsonc: the watchdog and pruning.
	scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
		ctx.waitUntil(runWatchdog(env, systemAccess("watchdog"), ctx, { now: controller.scheduledTime, runConclusion }));
	},
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, ctx: ExecutionContext | undefined): Promise<Response> {
	const { pathname } = new URL(request.url);
	if (pathname.startsWith("/console/auth/")) return handleConsoleAuth(request, env, fetch, ctx);
	if (pathname.startsWith("/api/")) return handleApi(request, env, fetch, undefined, ctx);
	if (pathname.startsWith("/install/linear")) return handleInstall(request, env);
	if (pathname === "/install/github") return handleGithubInstall(request, env);
	if (pathname === "/signin/github") return handleSignin(request);
	// Routed before a body is read: a transcript streams to R2, and the others have none.
	if (["/runner/attachment", "/runner/issue", "/runner/steps", "/runner/transcript"].includes(pathname) || (["/runner/activity", "/runner/reviews"].includes(pathname) && request.method === "GET"))
		return handleRunner(request, env, "", ctx);
	if (request.method === "GET" || request.method === "HEAD") return serveConsole(request, env);
	if (request.method !== "POST") return new Response("ok");
	const body = await request.text();

	if (pathname === "/linear-agent")
		return handleAgent(request, env, systemAccess("linear webhook"), body, ctx);

	if (pathname.startsWith("/runner/"))
		return handleRunner(request, env, body, ctx);

	if (pathname === "/github")
		return handleGithub(request, env, systemAccess("github webhook"), body, ctx);

	if (pathname === "/error-monitor" && env.MONITOR_WEBHOOK_SECRET) {
		const h = (n: string) => request.headers.get(n);
		const ok = verifyStandard(
			env.MONITOR_WEBHOOK_SECRET,
			h("webhook-id"),
			h("webhook-timestamp"),
			h("webhook-signature"),
			body,
		);
		if (!ok) return badSignature(env, ctx, "relay");
		const alert = parseBody(ErrorMonitorAlert, JSON.parse(body), "error monitor alert");
		log(env, ctx, { level: "info", source: "relay", kind: "webhook.received", outcome: "ok", delivery_id: h("webhook-id")?.slice(0, 200), message: "Received an error monitor alert", data: { event: "error-monitor" } });
		return dispatch(env, ctx, "error-monitor", alert);
	}

	return new Response("not found", { status: 404 });
}
