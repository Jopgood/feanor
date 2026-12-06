// Feanor relay.
// A Cloudflare Worker that receives signed webhooks and turns them into
// GitHub repository_dispatch events, which start .github/workflows/factory.yml.
//
//   POST /error-monitor  Standard Webhooks alert → `error-monitor`.
//   POST /linear-agent   Linear agent sessions (see linear-agent.js).
//   POST /github        GitHub App webhooks: installs, and pull request reviews → `github-review` (see github-app.js).
//   POST /runner/*      runner output, authenticated by Actions OIDC (see runner.js).
//   GET /install/linear  "Add to Linear" OAuth install; /install/github the GitHub App's.
//   GET /signin/github   "Sign in with GitHub" (see setup.js).
//   GET /setup           link a team/project to a repository (see setup.js).
//   /console/auth/*      "Sign in with GitHub" for the console (see console-auth.js).
//   /api/*               The console API, behind that sign-in: see api.js.
//   GET anything else    The console's static build (console/dist), for a signed-in user;
//                        without a session, a redirect to /console/auth/start.
import { createHmac, timingSafeEqual } from "node:crypto";
import { handleApi } from "./api.js";
import { handleConsoleAuth, readConsoleSession } from "./console-auth.js";
import { sendDispatch } from "./dispatch.js";
import { handleGithub } from "./github-app.js";
import { handleAgent, handleInstall } from "./linear-agent.js";
import { handleRunner } from "./runner.js";
import { handleGithubInstall, handleSetup, handleSignin } from "./setup.js";

const LINEAR_TOLERANCE_MS = 60_000;

// Standard Webhooks (standardwebhooks.com): base64 HMAC-SHA256 of
// `${id}.${timestamp}.${body}`, keyed by the secret after `whsec_`.
export function verifyStandard(secret, id, timestamp, signature, body, now = Date.now()) {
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

export function verifyLinear(secret, signature, body, now = Date.now()) {
	if (!secret || !signature) return false;
	const expected = Buffer.from(
		createHmac("sha256", secret).update(body).digest("hex"),
	);
	const actual = Buffer.from(signature);
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
		return false;
	const sent = JSON.parse(body).webhookTimestamp;
	return Math.abs(now - sent) <= LINEAR_TOLERANCE_MS;
}

async function dispatch(env, event_type, client_payload = {}) {
	const r = await sendDispatch(env, event_type, client_payload);
	return new Response(r.ok ? "dispatched" : "dispatch failed", {
		status: r.ok ? 202 : 502,
	});
}

/**
 * The web app manifest and its icons: public, because browsers fetch them without cookies.
 * Nothing in them is private; they make the console installable ("Install", "Add to Home Screen").
 */
export const isPublicAsset = (pathname) =>
	pathname === "/manifest.webmanifest" || /^\/icons\/[\w.-]+\.(png|svg)$/.test(pathname);

/**
 * The console's static build (the ASSETS binding), only with a console session, except the manifest
 * and icons. `run_worker_first` is on, so the Worker sees every request; without the binding (tests,
 * no build) GET answers "ok".
 */
export function serveConsole(request, env) {
	if (!env.ASSETS) return new Response("ok");
	if (isPublicAsset(new URL(request.url).pathname)) return env.ASSETS.fetch(request);
	if (!readConsoleSession(env, request)) {
		const { pathname, search } = new URL(request.url);
		const next = encodeURIComponent(pathname + search);
		return new Response(null, { status: 302, headers: { Location: `/console/auth/start?next=${next}`, "Cache-Control": "no-store" } });
	}
	return env.ASSETS.fetch(request);
}

export default {
	async fetch(request, env) {
		const { pathname } = new URL(request.url);
		if (pathname.startsWith("/console/auth/")) return handleConsoleAuth(request, env);
		if (pathname.startsWith("/api/")) return handleApi(request, env);
		if (pathname.startsWith("/install/linear")) return handleInstall(request, env);
		if (pathname === "/install/github") return handleGithubInstall(request, env);
		if (pathname === "/signin/github") return handleSignin(request, env);
		if (pathname.startsWith("/setup")) return handleSetup(request, env);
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
			const h = (n) => request.headers.get(n);
			const ok = verifyStandard(
				env.MONITOR_WEBHOOK_SECRET,
				h("webhook-id"),
				h("webhook-timestamp"),
				h("webhook-signature"),
				body,
			);
			if (!ok) return new Response("bad signature", { status: 401 });
			return dispatch(env, "error-monitor", JSON.parse(body));
		}

		return new Response("not found", { status: 404 });
	},
};
