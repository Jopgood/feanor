// GitHub App webhooks (hosted mode): keep the `installations` table in step
// with where the App is installed, so githubAuth can mint tokens per repo,
// and turn pull request reviews into `github-review` dispatches (review.js).
import { createHmac, timingSafeEqual } from "node:crypto";
import { handleReview } from "./review.js";

export function verifyGithub(secret, signature, body) {
	if (!secret || !signature) return false;
	const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
	const actual = Buffer.from(signature);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const text = (body, status = 200) => new Response(body, { status });
const names = (repos) => (repos ?? []).map((r) => r.full_name.toLowerCase());

// Links point at repositories, so they go when the App leaves a repository.
const unlink = (env, repos) =>
	Promise.all(repos.map((repo) => env.DB.prepare("DELETE FROM links WHERE repo = ?").bind(repo).run()));

const add = (env, id, repos) =>
	Promise.all(repos.map((repo) =>
		env.DB.prepare("INSERT OR IGNORE INTO installations (github_installation_id, repo) VALUES (?, ?)").bind(id, repo).run()));
const remove = (env, id, repos) =>
	Promise.all(repos.map((repo) =>
		env.DB.prepare("DELETE FROM installations WHERE github_installation_id = ? AND repo = ?").bind(id, repo).run()));

export async function handleGithub(request, env, body) {
	if (!verifyGithub(env.GITHUB_WEBHOOK_SECRET, request.headers.get("x-hub-signature-256"), body))
		return text("bad signature", 401);
	const event = request.headers.get("x-github-event");
	const p = JSON.parse(body);
	const id = p.installation?.id;
	if (!id) return text("ignored");

	if (event === "pull_request_review")
		return handleReview(env, p, request.headers.get("x-github-delivery"));

	if (event === "installation") {
		if (p.action === "created") await add(env, id, names(p.repositories));
		else if (p.action === "deleted") {
			await env.DB.prepare("DELETE FROM links WHERE repo IN (SELECT repo FROM installations WHERE github_installation_id = ?)").bind(id).run();
			await env.DB.prepare("DELETE FROM installations WHERE github_installation_id = ?").bind(id).run();
		} else return text("ignored");
		return text("ok");
	}
	if (event === "installation_repositories") {
		await add(env, id, names(p.repositories_added));
		await remove(env, id, names(p.repositories_removed));
		await unlink(env, names(p.repositories_removed));
		return text("ok");
	}
	return text("ignored");
}
