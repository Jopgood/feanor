// Feanor relay.
// A Cloudflare Worker that receives signed webhooks and turns them into
// GitHub repository_dispatch events, which start .github/workflows/factory.yml.
//
//   POST /error-monitor  Standard Webhooks alert → `error-monitor`.
//   POST /linear-agent   Linear agent sessions (see linear-agent.ts).
//   POST /github        GitHub App webhooks: installs, and pull request reviews → `github-review` (see github-app.ts).
//   POST /runner/*      runner output, authenticated by Actions OIDC (see runner.ts).
//   GET /install/linear  "Add to Linear" OAuth install; /install/github the GitHub App's.
//   GET /signin/github   the console's sign-in, then Add a project (see github-install.ts).
//   /setup, /setup/*     retired: GET redirects to the console's Add a project (/#/add), POST is 410.
//   /console/auth/*      "Sign in with GitHub" for the console (see console-auth.ts).
//   /api/*               The console API, behind that sign-in: see api.ts, and projects.ts for Add a project.
//   GET anything else    The console's static build (console/dist), for a signed-in user;
//                        without a session, a redirect to /console/auth/start.
//
// Bodies are parsed with zod after authentication (body.ts): a webhook body that doesn't
// match its schema gets 400 with the error text. An unauthenticated request still gets 401.
import { createHmac, timingSafeEqual } from "node:crypto";
import { SchemaError } from "../../runner/schemas/parse.ts";
import { handleApi } from "./api.ts";
import { handleConsoleAuth, readConsoleSession } from "./console-auth.ts";
import { sendDispatch } from "./dispatch.ts";
import { handleGithub } from "./github-app.ts";
import { handleAgent, handleInstall } from "./linear-agent.ts";
import { handleRunner } from "./runner.ts";
import { ADD_PROJECT, handleGithubInstall, handleSignin } from "./github-install.ts";
import { BodyError, parseBody } from "./body.ts";
import { ErrorMonitorAlert } from "./schemas/error-monitor.ts";
import { SignedBody } from "./schemas/linear.ts";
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

async function dispatch(env: Env, event_type: string, client_payload: unknown = {}): Promise<Response> {
	const r = await sendDispatch(env, event_type, client_payload);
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

/**
 * A request body that failed its schema gets 400 with the error text. Any other SchemaError is a
 * bad upstream response that a route didn't handle: it is logged and fails as an uncaught error.
 */
async function answerBodyErrors(handle: () => Promise<Response>): Promise<Response> {
	try {
		return await handle();
	} catch (e) {
		if (e instanceof BodyError) return new Response(e.message, { status: 400 });
		if (e instanceof SchemaError) console.log(e.message);
		throw e;
	}
}

/** The old setup page, replaced by the console's Add a project: GET goes there, a form post is gone. */
export function retiredSetup(request: Request): Response {
	if (request.method === "GET" || request.method === "HEAD")
		return new Response(null, { status: 302, headers: { Location: ADD_PROJECT } });
	return new Response(`/setup is retired. Add a project in the console: ${new URL(request.url).origin}${ADD_PROJECT}`, { status: 410 });
}

export default {
	fetch(request: Request, env: Env): Promise<Response> {
		return answerBodyErrors(() => route(request, env));
	},
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
	const { pathname } = new URL(request.url);
	if (pathname.startsWith("/console/auth/")) return handleConsoleAuth(request, env);
	if (pathname.startsWith("/api/")) return handleApi(request, env);
	if (pathname.startsWith("/install/linear")) return handleInstall(request, env);
	if (pathname === "/install/github") return handleGithubInstall(request, env);
	if (pathname === "/signin/github") return handleSignin(request);
	if (pathname === "/setup" || pathname.startsWith("/setup/")) return retiredSetup(request);
	if (pathname === "/runner/attachment") return handleRunner(request, env, "");
	if (request.method === "GET" || request.method === "HEAD") return serveConsole(request, env);
	if (request.method !== "POST") return new Response("ok");
	const body = await request.text();

	if (pathname === "/linear-agent")
		return handleAgent(request, env, body);

	if (pathname.startsWith("/runner/"))
		return handleRunner(request, env, body);

	if (pathname === "/github")
		return handleGithub(request, env, body);

	if (pathname === "/error-monitor" && env.MONITOR_WEBHOOK_SECRET) {
		const h = (n: string) => request.headers.get(n);
		const ok = verifyStandard(
			env.MONITOR_WEBHOOK_SECRET,
			h("webhook-id"),
			h("webhook-timestamp"),
			h("webhook-signature"),
			body,
		);
		if (!ok) return new Response("bad signature", { status: 401 });
		return dispatch(env, "error-monitor", parseBody(ErrorMonitorAlert, JSON.parse(body), "error monitor alert"));
	}

	return new Response("not found", { status: 404 });
}
