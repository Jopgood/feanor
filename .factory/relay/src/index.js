// Feanor relay.
// A Cloudflare Worker that receives signed webhooks and turns them into
// GitHub repository_dispatch events, which start .github/workflows/factory.yml.
//
//   POST /linear         Linear webhook (Issues, Comments) → `linear-poll`, which
//                        runs linear-intake.mjs right away instead of on its cron.
//   POST /error-monitor  Standard Webhooks alert → `error-monitor`.
//   POST /linear-agent   Hosted mode: Linear agent sessions (see linear-agent.js).
//   POST /github        Hosted mode: GitHub App webhooks (see github-app.js).
//   POST /runner/*      Hosted mode: runner output, authenticated by Actions OIDC (see runner.js).
//   GET /install/linear  Hosted mode: "Add to Linear" OAuth install; /install/github the GitHub App's.
//   GET /setup           Hosted mode: link a team/project to a repository (see setup.js).
//   /api/*               The console API (local only): see api.js.
//   cron (wrangler.jsonc) `linear-poll` on a schedule, as a backstop for missed
//                        webhooks. GitHub's own schedule is unreliable.
import { createHmac, timingSafeEqual } from "node:crypto";
import { handleApi } from "./api.js";
import { mode } from "./config.js";
import { sendDispatch } from "./dispatch.js";
import { handleGithub } from "./github-app.js";
import { handleAgent, handleInstall } from "./linear-agent.js";
import { handleRunner } from "./runner.js";
import { handleGithubInstall, handleSetup } from "./setup.js";

const FACTORY_COMMENT = /^(\*\*Feanor|Feanor picked)/;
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

/** Whether a Linear event could need the factory: a human comment, or a factory-labelled issue. */
export function linearWants(p) {
	if (p.type === "Comment" && p.action === "create")
		return !FACTORY_COMMENT.test(p.data?.body ?? "");
	if (p.type === "Issue" && (p.action === "create" || p.action === "update")) {
		// Payloads without label names still poke; the poller does the real filtering.
		const labels = p.data?.labels;
		return !labels || labels.some((l) => l.name === "factory");
	}
	return false;
}

async function dispatch(env, event_type, client_payload = {}) {
	const r = await sendDispatch(env, event_type, client_payload);
	return new Response(r.ok ? "dispatched" : "dispatch failed", {
		status: r.ok ? 202 : 502,
	});
}

export default {
	async scheduled(_controller, env) {
		await dispatch(env, "linear-poll");
	},

	async fetch(request, env) {
		const { pathname } = new URL(request.url);
		if (pathname.startsWith("/api/")) return handleApi(request, env);
		// Hosted mode only: single mode keeps exactly the routes it had.
		if (mode(env) === "hosted" && pathname.startsWith("/install/linear"))
			return handleInstall(request, env);
		if (mode(env) === "hosted" && pathname === "/install/github") return handleGithubInstall(request, env);
		if (mode(env) === "hosted" && pathname.startsWith("/setup")) return handleSetup(request, env);
		if (pathname === "/runner/attachment" && mode(env) === "hosted")
			return handleRunner(request, env, "");
		if (request.method !== "POST") return new Response("ok");
		const body = await request.text();

		if (pathname === "/linear") {
			const sig = request.headers.get("linear-signature");
			if (!verifyLinear(env.LINEAR_WEBHOOK_SECRET, sig, body))
				return new Response("bad signature", { status: 401 });
			if (!linearWants(JSON.parse(body))) return new Response("ignored");
			return dispatch(env, "linear-poll");
		}

		if (pathname === "/linear-agent" && mode(env) === "hosted")
			return handleAgent(request, env, body);

		if (pathname.startsWith("/runner/") && mode(env) === "hosted")
			return handleRunner(request, env, body);

		if (pathname === "/github" && mode(env) === "hosted")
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
