// GitHub App webhooks (hosted mode): keep the `installations` table in step
// with where the App is installed, so githubAuth can mint tokens per repo,
// and turn pull request reviews into `github-review` dispatches (review.ts).
import { createHmac, timingSafeEqual } from "node:crypto";
import { parse } from "../../runner/schemas/parse.ts";
import { parseBody } from "./body.ts";
import { appJwt } from "./config.ts";
import { badSignature } from "./index.ts";
import { logIn, word } from "./log.ts";
import { handleReview } from "./review.ts";
import { InstallationInfo } from "./schemas/github.ts";
import { GitHubWebhook, InstallationEvent, PullRequestReviewEvent } from "./schemas/github-webhooks.ts";
import type { LogScope } from "./types/activity.ts";
import type { Env } from "./types/env.ts";
import type { FetchFn } from "./types/fetch.ts";
import { OPTIONAL_PERMISSIONS, REQUIRED_EVENTS, REQUIRED_PERMISSIONS } from "./types/permissions.ts";
import type { Permission, PermissionGaps } from "./types/permissions.ts";

export function verifyGithub(secret: string | undefined, signature: string | null, body: string): boolean {
	if (!secret || !signature) return false;
	const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
	const actual = Buffer.from(signature);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const text = (body: string, status = 200) => new Response(body, { status });
const names = (repos: readonly { full_name: string }[] | null | undefined) => (repos ?? []).map((r) => r.full_name.toLowerCase());

// Links point at repositories, so they go when the App leaves a repository.
const unlink = (env: Env, repos: string[]) =>
	Promise.all(repos.map((repo) => env.DB.prepare("DELETE FROM links WHERE repo = ?").bind(repo).run()));

const add = (env: Env, id: number, repos: string[]) =>
	Promise.all(repos.map((repo) =>
		env.DB.prepare("INSERT OR IGNORE INTO installations (github_installation_id, repo) VALUES (?, ?)").bind(id, repo).run()));
const remove = (env: Env, id: number, repos: string[]) =>
	Promise.all(repos.map((repo) =>
		env.DB.prepare("DELETE FROM installations WHERE github_installation_id = ? AND repo = ?").bind(id, repo).run()));

export async function handleGithub(request: Request, env: Env, body: string, ctx?: ExecutionContext): Promise<Response> {
	if (!verifyGithub(env.GITHUB_WEBHOOK_SECRET, request.headers.get("x-hub-signature-256"), body))
		return badSignature(env, ctx, "github");
	const event = request.headers.get("x-github-event");
	const json: unknown = JSON.parse(body);
	const hook = parseBody(GitHubWebhook, json, `GitHub ${event} webhook`);
	const said = { event: word(event), action: word(hook.action) };
	const scope: LogScope = { ctx, source: "github", ids: { delivery_id: request.headers.get("x-github-delivery")?.slice(0, 200) ?? null, repo: hook.repository?.full_name ?? null } };
	const received = () =>
		logIn(env, scope, { kind: "webhook.received", level: "info", outcome: "ok", message: `Received a GitHub ${said.event ?? "webhook"}${said.action ? ` (${said.action})` : ""}`, data: said });
	const ignored = (reason: string) => {
		logIn(env, scope, { kind: "webhook.ignored", level: "info", outcome: "skipped", message: `Ignored a GitHub webhook: ${reason}`, data: { ...said, reason } });
		return text("ignored");
	};
	const id = hook.installation?.id;
	if (!id) return ignored("no installation");

	if (event === "pull_request_review") {
		received();
		return handleReview(env, parseBody(PullRequestReviewEvent, json, "GitHub pull_request_review webhook"), request.headers.get("x-github-delivery"), scope);
	}

	if (event === "installation" || event === "installation_repositories") {
		const p = parseBody(InstallationEvent, json, `GitHub ${event} webhook`);
		if (event === "installation" && p.action !== "created" && p.action !== "deleted") return ignored("installation change Feanor doesn't track");
		received();
		if (event === "installation_repositories") {
			await add(env, id, names(p.repositories_added));
			await remove(env, id, names(p.repositories_removed));
			await unlink(env, names(p.repositories_removed));
			return text("ok");
		}
		if (p.action === "created") await add(env, id, names(p.repositories));
		else if (p.action === "deleted") {
			await env.DB.prepare("DELETE FROM links WHERE repo IN (SELECT repo FROM installations WHERE github_installation_id = ?)").bind(id).run();
			await env.DB.prepare("DELETE FROM installations WHERE github_installation_id = ?").bind(id).run();
		}
		return text("ok");
	}
	return ignored("event Feanor doesn't handle");
}

// ---------- what an installation granted (Add a project, behavior 4) ----------

/** `GET /app/installations/:id` with the App JWT: its permissions and events. */
export async function installationInfo(
	env: Env,
	id: number,
	fetchImpl: FetchFn = fetch,
	jwt: (env: Env) => Promise<string> = appJwt,
): Promise<InstallationInfo> {
	const r = await fetchImpl(`https://api.github.com/app/installations/${id}`, {
		headers: {
			Authorization: `Bearer ${await jwt(env)}`,
			Accept: "application/vnd.github+json",
			"User-Agent": "feanor-relay",
		},
	});
	if (!r.ok) throw new Error(`installation ${id}: ${r.status}`);
	return parse(InstallationInfo, await r.json(), `GitHub installation ${id}`);
}

const LEVEL: Record<string, number> = { read: 1, write: 2, admin: 3 };
const grants = (info: InstallationInfo, p: Permission) => (LEVEL[info.permissions?.[p.key] ?? ""] ?? 0) >= (LEVEL[p.access] ?? 0);
const label = (p: Permission) => `${p.label} (${p.access})`;

/** The installation's settings page, where an owner accepts new permissions. */
export function installationSettingsUrl(info: Pick<InstallationInfo, "id" | "html_url" | "account">): string {
	if (info.html_url) return info.html_url;
	return info.account?.type === "Organization"
		? `https://github.com/organizations/${info.account.login}/settings/installations/${info.id}`
		: `https://github.com/settings/installations/${info.id}`;
}

/** What `info` lacks of what Feanor needs: required permissions and events, and the optional Secrets. */
export function permissionGaps(info: InstallationInfo): PermissionGaps {
	const events = new Set(info.events ?? []);
	const secrets = LEVEL[info.permissions?.secrets ?? ""] ?? 0;
	return {
		missing: REQUIRED_PERMISSIONS.filter((p) => !grants(info, p)).map(label),
		optional: OPTIONAL_PERMISSIONS.filter((p) => !grants(info, p)).map(label),
		events: REQUIRED_EVENTS.filter((e) => !events.has(e.key)).map((e) => e.label),
		secrets: { read: secrets >= 1, write: secrets >= 2 },
		settingsUrl: installationSettingsUrl(info),
	};
}
