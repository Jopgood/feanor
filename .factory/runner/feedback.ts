// Records what happened to a review's findings and what people said about them, in the relay
// (specs/review-measures.md, "Runner: recording"). The decisions are in outcomes.ts. Every text is
// redacted before it leaves the job. Nothing here throws: a failure is a warning, and the task goes on.
import { fetchCommit, gitIn, pullCommit } from "./git.ts";
import { openFeedback, reviewComments, stageFeedback } from "./outcomes.ts";
import { findKnownValue, knownSecrets, redactor } from "./redact.ts";
import { causeText, oidcToken, refused, relayUrl, retryingFetch, sendRelay } from "./report.ts";
import { FeedbackResponse, type FeedbackUpload, MAX_COMMENT, MAX_FEEDBACK, type NewOutcome, type OutcomesUpload } from "./schemas/feedback.ts";
import { PullBase, PullCommentPages, WrittenReview } from "./schemas/github.ts";
import { parse } from "./schemas/parse.ts";
import type { StageOutputs } from "./schemas/state.ts";
import { heldTokens } from "./trace-capture.ts";
import type { FeedbackContext, StageFeedback } from "./types/feedback.ts";
import type { RelayOptions } from "./types/io.ts";

/** One request's limit: recording is a side channel, so a slow relay doesn't hold up the task for long. */
const TIMEOUT_MS = 30_000;

const warn = (text: string): void => console.log(`::warning::${text.replace(/\s*\n\s*/g, " ")}`);

const timed = (relay: RelayOptions = {}): RelayOptions => {
	const { fetchFn = fetch } = relay;
	return { ...relay, fetchFn: (url, init) => fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }) };
};

/** `items` redacted. One that still holds a known value is left out. */
function redacted<T>(items: readonly T[], what: string): T[] {
	const secrets = knownSecrets(process.env, heldTokens());
	const redact = redactor(secrets);
	return items.flatMap((item) => {
		// The same shape: only strings change, and none of the fields these hold besides texts look like a secret.
		const clean = redact(item) as T;
		const found = findKnownValue(JSON.stringify(clean), secrets);
		if (found) warn(`${what} was not recorded: the value of ${found} was still in it after redaction.`);
		return found ? [] : [clean];
	});
}

/**
 * Posts `items` in order. The relay takes all of a request or nothing, so a refused one is sent again
 * in halves: one bad entry, such as a finding of a review that was never stored, doesn't lose the others.
 */
async function sendItems<T>(route: "outcomes" | "feedback", items: readonly T[], body: (items: readonly T[]) => OutcomesUpload | FeedbackUpload, relay: RelayOptions): Promise<void> {
	if (!items.length) return;
	const halves = async (at: number) => {
		await sendItems(route, items.slice(0, at), body, relay);
		await sendItems(route, items.slice(at), body, relay);
	};
	if (items.length > MAX_FEEDBACK) return halves(MAX_FEEDBACK);
	const r = await sendRelay("POST", route, "application/json", JSON.stringify(body(items)), relay);
	if (r.ok) return;
	if ((r.status === 400 || r.status === 404) && items.length > 1) return halves(Math.ceil(items.length / 2));
	const error = await refused(route, r);
	if (r.status !== 400 && r.status !== 404) throw error;
	warn(`The relay refused 1 of the ${route} of a review: ${error.message}`);
}

/** Stores outcomes of a pull request's findings, in the order they were set. */
export async function sendOutcomes(pr: number, outcomes: readonly NewOutcome[], relay?: RelayOptions): Promise<void> {
	try {
		await sendItems("outcomes", redacted(outcomes, "An outcome"), (some) => ({ pr, outcomes: [...some] }), timed(relay));
	} catch (e) {
		warn(`Recording what happened to findings of #${pr} failed: ${causeText(e)}`);
	}
}

async function readFeedback(pr: number, relay: RelayOptions): Promise<FeedbackResponse> {
	const { env = process.env, fetchFn = fetch, retryDelayMs } = relay;
	const url = relayUrl(env);
	const send = retryingFetch(fetchFn, retryDelayMs);
	const token = await oidcToken(url, env, send);
	const r = await send(`${url}/runner/feedback?pr=${pr}`, { headers: { Authorization: `Bearer ${token}` } });
	if (!r.ok) throw await refused("feedback", r);
	return parse(FeedbackResponse, await r.json(), "relay /runner/feedback response");
}

/** Records the feedback of one run that a person's review started. */
export function createFeedback({ repo, issue, pr, review, gh, checkout, relay }: FeedbackContext): StageFeedback {
	const api = `repos/${repo}/pulls/${pr}`;
	const options = timed(relay);

	/** Tells which commits are the pull request's own, as its branch is now. It is read only when a stage names one. */
	const commits = (): ((named: unknown) => string | null) => {
		const git = gitIn(checkout);
		let range: { head: string; mergeBase: string } | null = null;
		return (named) => {
			if (!named) return null;
			try {
				if (!range) {
					const { base } = parse(PullBase, JSON.parse(gh(["api", api])), `GitHub pull request ${repo}#${pr}`);
					const head = fetchCommit(git, `refs/pull/${pr}/head`);
					range = { head, mergeBase: git("merge-base", fetchCommit(git, `refs/heads/${base.ref}`), head).trim() };
				}
				return pullCommit(git, named, range);
			} catch (e) {
				warn(`Checking a commit of #${pr} failed, so it isn't recorded: ${causeText(e)}`);
				return null;
			}
		};
	};

	return {
		async recordReview() {
			try {
				const written = parse(WrittenReview, JSON.parse(gh(["api", `${api}/reviews/${review}`])), `GitHub review ${review} on ${repo}#${pr}`);
				// All of the pull request's: a review's own list has no line numbers, and not the comments it replies to.
				const all = parse(PullCommentPages, JSON.parse(gh(["api", "--paginate", "--slurp", `${api}/comments?per_page=100`]) || "[]"), `GitHub comments of ${repo}#${pr}`).flat();
				const comments = redacted(reviewComments(written, all), "A comment").map((c) => ({ ...c, body: c.body.slice(0, MAX_COMMENT) }));
				await sendItems("feedback", comments, (some) => ({ pr, issue, comments: [...some], answers: [] }), options);
			} catch (e) {
				warn(`Recording the comments of a review of #${pr} failed: ${causeText(e)}`);
			}
		},
		async read() {
			try {
				return openFeedback(await readFeedback(pr, options));
			} catch (e) {
				warn(`Reading the findings and comments of #${pr} failed, so the stage runs without them: ${causeText(e)}`);
				return null;
			}
		},
		async recordStage(outputs, shown, traceId) {
			try {
				const { outcomes, answers, dropped } = stageFeedback(outputs, shown, commits(), traceId);
				if (dropped) warn(`${dropped} of the stage's outcomes and comments on #${pr} didn't match what it was given, or named no commit of the pull request, and ${dropped === 1 ? "isn't" : "aren't"} recorded.`);
				await sendOutcomes(pr, outcomes, relay);
				await sendItems("feedback", redacted(answers, "An answer to a comment"), (some) => ({ pr, issue, comments: [], answers: [...some] }), options);
			} catch (e) {
				warn(`Recording what a stage did about the comments on #${pr} failed: ${causeText(e)}`);
			}
		},
	};
}

/** Takes `outcomes` and `comments` out of a stage's outputs: they go to the relay, not in the task state. */
export function takeFeedback(outputs: StageOutputs): Pick<StageOutputs, "outcomes" | "comments"> {
	const { outcomes, comments } = outputs;
	delete outputs.outcomes;
	delete outputs.comments;
	return { outcomes, comments };
}
