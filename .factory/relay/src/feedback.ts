// What happened to a review's findings, and what people said about them (specs/review-measures.md), in
// D1's `finding_outcomes` and `review_comments` tables. The bodies are in runner/schemas/feedback.ts.
//
//   POST /runner/outcomes        an OutcomesUpload: outcomes of a pull request's findings
//   POST /runner/feedback        a FeedbackUpload: comments on a pull request, and what runs did about them
//   GET /runner/feedback?pr=<n>  a FeedbackResponse: the pull request's findings and unanswered comments
//
// The caller is authenticated by runner.ts, which passes its `run` access: the token's repository,
// lowercased, so a repository writes and reads only its own. Sending the same again adds nothing.
import { type FeedbackResponse, FeedbackUpload, OutcomesUpload } from "../../runner/schemas/feedback.ts";
import { parseBody } from "./body.ts";
import { isInstalled } from "./data/installations.ts";
import { currentOutcome, pullOutcomes, saveOutcomes } from "./data/outcomes.ts";
import { saveFeedback, unansweredComments } from "./data/review-comments.ts";
import { firstReported, pullFindings } from "./data/reviews.ts";
import { StatusError } from "./errors.ts";
import { positive } from "./reviews.ts";
import type { RunAccess } from "./types/access.ts";
import type { Env } from "./types/env.ts";

const text = (s: string, status = 200) => new Response(s, { status });

async function mustBeInstalled(env: Env, access: RunAccess): Promise<void> {
	if (!(await isInstalled(access, env.DB, access.repo))) throw new StatusError(403, "the GitHub App is not installed on this repository");
}

export async function handleOutcomes(env: Env, access: RunAccess, json: unknown, now: number = Date.now()): Promise<Response> {
	const upload = parseBody(OutcomesUpload, json, "runner outcomes");
	await mustBeInstalled(env, access);
	await saveOutcomes(access, env.DB, access.repo, upload, now);
	return text("ok");
}

export async function handleFeedback(env: Env, access: RunAccess, json: unknown): Promise<Response> {
	const upload = parseBody(FeedbackUpload, json, "runner feedback");
	await mustBeInstalled(env, access);
	await saveFeedback(access, env.DB, access.repo, upload);
	return text("ok");
}

export async function handleFeedbackRead(request: Request, env: Env, access: RunAccess): Promise<Response> {
	const pr = positive(new URL(request.url).searchParams, "pr");
	if (pr === null) return text("bad request", 400);
	const [found, outcomes, comments] = await Promise.all([
		pullFindings(access, env.DB, access.repo, pr),
		pullOutcomes(access, env.DB, access.repo, pr),
		unansweredComments(access, env.DB, access.repo, pr),
	]);
	const first = firstReported(found);
	const findings = found
		.filter((f) => f.agreed && first(f) === f)
		.map(({ review_id, seq, verdict, severity, file, line, title, detail }) => {
			const current = currentOutcome(outcomes.filter((o) => o.review_id === review_id && o.seq === seq));
			if (!current) return { review_id, seq, verdict, severity, file, line, title, detail, outcome: null };
			const { outcome, source, set_by, note, commit_sha, trace_id, created_at } = current;
			return { review_id, seq, verdict, severity, file, line, title, detail, outcome: { outcome, source, set_by, note, commit_sha, trace_id, created_at } };
		});
	const answer: FeedbackResponse = { findings, comments };
	return Response.json(answer);
}
