// Reviews of Feanor's pull requests (specs/review-stage.md), in D1's `reviews` and `findings` tables.
//
//   POST /runner/reviews                   a ReviewUpload (runner/schemas/review.ts): one review and its findings
//   GET /runner/reviews?pr=<n>&issue=<n>   {last_reviewed_sha, reviews}: the pull request's last reviewed
//                                          commit, and the reviews of the task with that tracking issue
//
// The caller is authenticated by runner.ts, which passes its `run` access: the token's repository,
// lowercased, so a repository writes and reads only its own reviews. The SQL is in data/reviews.ts.
// The `pull_request_review` webhook is in review.ts.
import { type ReviewsResponse, ReviewUpload } from "../../runner/schemas/review.ts";
import { parseBody } from "./body.ts";
import { isInstalled } from "./data/installations.ts";
import { lastReviewedSha, saveReview, taskReviews } from "./data/reviews.ts";
import type { RunAccess } from "./types/access.ts";
import type { Env } from "./types/env.ts";

const text = (s: string, status = 200) => new Response(s, { status });

export async function handleReview(env: Env, access: RunAccess, body: string, now: number = Date.now()): Promise<Response> {
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return text("bad request", 400);
	}
	const upload = parseBody(ReviewUpload, json, "runner reviews");
	if (!(await isInstalled(access, env.DB, access.repo))) return text("the GitHub App is not installed on this repository", 403);
	return (await saveReview(access, env.DB, access.repo, upload, now)) ? text("ok") : text("this review is already stored", 409);
}

/** A query parameter that must be a positive whole number, or null. */
export function positive(params: URLSearchParams, name: string): number | null {
	const raw = params.get(name) ?? "";
	const n = Number(raw);
	return /^\d+$/.test(raw) && Number.isSafeInteger(n) && n > 0 ? n : null;
}

export async function handleReviews(request: Request, env: Env, access: RunAccess): Promise<Response> {
	const params = new URL(request.url).searchParams;
	const pr = positive(params, "pr");
	const issue = positive(params, "issue");
	if (pr === null || issue === null) return text("bad request", 400);
	const [last_reviewed_sha, reviews] = await Promise.all([lastReviewedSha(access, env.DB, access.repo, pr), taskReviews(access, env.DB, access.repo, issue)]);
	const answer: ReviewsResponse = { last_reviewed_sha, reviews };
	return Response.json(answer);
}
