// A pull request review on a factory pull request resumes that task: this
// maps the review (from the GitHub App's `pull_request_review` webhook) to a
// tracking issue and dispatches `github-review`. The runner reads the review.
import { parse } from "../../runner/schemas/parse.ts";
import type { TaskState } from "../../runner/schemas/state.ts";
import { readState } from "../../runner/state.ts";
import { parseBody } from "./body.ts";
import { githubAuth } from "./config.ts";
import { firstDelivery, forgetDelivery } from "./data/deliveries.ts";
import { isInstalled } from "./data/installations.ts";
import { originOf } from "./data/origins.ts";
import { sendDispatch } from "./dispatch.ts";
import { errorData, logIn, withIds } from "./log.ts";
import { SubmittedReviewEvent } from "./schemas/github-webhooks.ts";
import type { PullRequestReviewEvent } from "./schemas/github-webhooks.ts";
import { Issue, IssueComments, Issues, ReviewComments } from "./schemas/github.ts";
import { taskIds } from "./task-ids.ts";
import type { Access } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { Env } from "./types/env.ts";
import type { GetFn } from "./types/github.ts";

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const SCAN = 50;
const text = (s: string, status = 200) => new Response(s, { status });

/** Rule: who and what counts, from the payload alone. Returns a reason to ignore, or null. */
export function ignoreReview(p: PullRequestReviewEvent): string | null {
	const { review: r, pull_request: pr } = p;
	if (p.action !== "submitted" || !r || !pr) return "not a submitted review";
	if (r.user?.type === "Bot") return "bot reviewer";
	if (!TRUSTED.has(r.author_association ?? "")) return "untrusted reviewer";
	if (pr.state !== "open") return "pull request is not open";
	const head = pr.head?.repo?.full_name?.toLowerCase();
	if (!head || head !== pr.base?.repo?.full_name?.toLowerCase()) return "fork pull request";
	return null;
}

/** Issue numbers a pull request description names. Only hints: state confirms them. */
export function prCandidates(body: string | null | undefined): number[] {
	const found = new Set<number>();
	for (const m of String(body ?? "").matchAll(/(?:tracking issue:?|closes|refs|fixes)\s+#(\d+)/gi)) found.add(Number(m[1]));
	return [...found];
}

/** True if any string in `value` equals `url`. */
function mentions(value: unknown, url: string): boolean {
	if (typeof value === "string") return value === url;
	if (value && typeof value === "object") return Object.values(value).some((v) => mentions(v, url));
	return false;
}

/** The task state references the pull request: an output (`pr`, `spec_pr`, …) is its URL. */
export const stateReferences = (state: TaskState | null | undefined, url: string): boolean => mentions(state?.outputs, url);

const api = (token: string): GetFn => (path) =>
	fetch(`https://api.github.com/${path}`, {
		headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" },
	});

async function taskState(get: GetFn, repo: string, number: number): Promise<TaskState | null> {
	const r = await get(`repos/${repo}/issues/${number}/comments?per_page=100`);
	if (!r.ok) throw new Error(`comments of #${number}: ${r.status}`);
	return readState(parse(IssueComments, await r.json(), `GitHub comments of #${number}`))?.state ?? null;
}

/**
 * The tracking issue whose task owns pull request `pr`, or null. A description
 * candidate counts only if the task state names the PR, or its origin is
 * recorded and a bot opened it; else the newest open issues are scanned for the PR URL.
 */
export async function taskForPullRequest(
	env: Env,
	access: Access,
	repo: string,
	pr: SubmittedReviewEvent["pull_request"],
	get: GetFn,
): Promise<number | null> {
	for (const n of prCandidates(pr.body)) {
		const r = await get(`repos/${repo}/issues/${n}`);
		if (!r.ok) continue;
		const issue = parse(Issue, await r.json(), `GitHub issue #${n}`);
		if (issue.pull_request || issue.state !== "open") continue;
		const state = await taskState(get, repo, n);
		let ok = stateReferences(state, pr.html_url);
		if (!ok && pr.user?.type === "Bot")
			ok = (await originOf(access, env.DB, repo, n)) !== null;
		if (ok) return state?.stopped ? null : n;
	}
	const r = await get(`repos/${repo}/issues?state=open&per_page=${SCAN}`);
	if (!r.ok) throw new Error(`open issues: ${r.status}`);
	const issues = parse(Issues, await r.json(), "GitHub open issues").filter((i) => !i.pull_request).slice(0, SCAN);
	const states = await Promise.all(issues.map((i) => taskState(get, repo, i.number).catch(() => null)));
	const at = states.findIndex((s) => stateReferences(s, pr.html_url));
	return at < 0 || states[at]?.stopped ? null : (issues[at]?.number ?? null);
}

/** An approval counts only with a body or line comments. */
async function hasContent(r: SubmittedReviewEvent["review"], get: GetFn, repo: string, pr: number): Promise<boolean> {
	if (r.state?.toLowerCase() !== "approved" || r.body?.trim()) return true;
	const c = await get(`repos/${repo}/pulls/${pr}/reviews/${r.id}/comments?per_page=1`);
	return c.ok && parse(ReviewComments, await c.json(), "GitHub review comments").length > 0;
}

export async function handleReview(
	env: Env,
	access: Access,
	event: PullRequestReviewEvent,
	delivery: string | null,
	scope: LogScope = { ctx: undefined, source: "github" },
): Promise<Response> {
	// Each reason is Feanor's own words, so it can go in the row as well as the answer.
	const ignored = (why: string) => {
		logIn(env, scope, { kind: "webhook.ignored", level: "info", outcome: "skipped", message: `Ignored a pull request review: ${why}`, data: { event: "pull_request_review", reason: why } });
		return text(`ignored: ${why}`);
	};
	const why = ignoreReview(event);
	if (why) return ignored(why);
	const p = parseBody(SubmittedReviewEvent, event, "GitHub pull_request_review webhook");
	const { review: r, pull_request: pr } = p;
	const repo = p.repository.full_name.toLowerCase();
	scope = withIds(scope, { repo, integration: "github" });
	const id = delivery ?? `review:${r.id}`;
	if (!(await firstDelivery(env, id))) {
		logIn(env, scope, { kind: "webhook.ignored", level: "info", outcome: "skipped", message: "Ignored a pull request review: duplicate", data: { event: "pull_request_review", reason: "duplicate" } });
		return text("duplicate");
	}
	try {
		if (!(await isInstalled(access, env.DB, repo))) return ignored("not installed");
		const get = api((await githubAuth(env, access, repo)).token);
		if (!(await hasContent(r, get, repo, pr.number))) return ignored("empty approval");
		const issue = await taskForPullRequest(env, access, repo, pr, get);
		if (!issue) return ignored("no task");
		scope = withIds(scope, { issue });
		// The rows from here on name the task's origin. Not knowing it doesn't hold up the review.
		try {
			scope = withIds(scope, await taskIds(env, access, repo, issue));
		} catch (e) {
			logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: "Couldn't look up where a reviewed task came from", data: errorData("review task ids", e) });
		}
		const res = await sendDispatch(env, access, "github-review", {
			issue, pr: pr.number, review: r.id, reviewer: r.user.login, state: r.state, repo,
		}, repo, scope);
		if (!res.ok) throw new Error(`dispatch ${res.status}`);
		return text("dispatched", 202);
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't send a pull request review to its task", data: errorData("review", e) });
		await forgetDelivery(env, id);
		return text("dispatch failed", 502);
	}
}
