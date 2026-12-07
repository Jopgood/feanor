// GitHub App webhooks (hosted mode): keep the `installations` table in step
// with where the App is installed, so githubAuth can mint tokens per repo,
// and turn pull request reviews into `github-review` dispatches (review.ts).
import { createHmac, timingSafeEqual } from "node:crypto";
import { parseBody } from "./body.ts";
import { handleReview } from "./review.ts";
import { GitHubWebhook, InstallationEvent, PullRequestReviewEvent } from "./schemas/github-webhooks.ts";
import type { Env } from "./types/env.ts";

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

export async function handleGithub(request: Request, env: Env, body: string): Promise<Response> {
	if (!verifyGithub(env.GITHUB_WEBHOOK_SECRET, request.headers.get("x-hub-signature-256"), body))
		return text("bad signature", 401);
	const event = request.headers.get("x-github-event");
	const json: unknown = JSON.parse(body);
	const id = parseBody(GitHubWebhook, json, `GitHub ${event} webhook`).installation?.id;
	if (!id) return text("ignored");

	if (event === "pull_request_review")
		return handleReview(env, parseBody(PullRequestReviewEvent, json, "GitHub pull_request_review webhook"), request.headers.get("x-github-delivery"));

	if (event === "installation" || event === "installation_repositories") {
		const p = parseBody(InstallationEvent, json, `GitHub ${event} webhook`);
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
		} else return text("ignored");
		return text("ok");
	}
	return text("ignored");
}
