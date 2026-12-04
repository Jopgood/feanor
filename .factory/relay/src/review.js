// A pull request review on a factory pull request resumes that task: this
// maps the review (from the GitHub App's `pull_request_review` webhook) to a
// tracking issue and dispatches `github-review`. The runner reads the review.
import { readState } from "../../runner/state.mjs";
import { githubAuth } from "./config.js";
import { firstDelivery, forgetDelivery } from "./deliveries.js";
import { sendDispatch } from "./dispatch.js";

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const SCAN = 50;
const text = (s, status = 200) => new Response(s, { status });

/** Rule: who and what counts, from the payload alone. Returns a reason to ignore, or null. */
export function ignoreReview(p) {
	const { review: r, pull_request: pr } = p;
	if (p.action !== "submitted" || !r || !pr) return "not a submitted review";
	if (r.user?.type === "Bot") return "bot reviewer";
	if (!TRUSTED.has(r.author_association)) return "untrusted reviewer";
	if (pr.state !== "open") return "pull request is not open";
	const head = pr.head?.repo?.full_name?.toLowerCase();
	if (!head || head !== pr.base?.repo?.full_name?.toLowerCase()) return "fork pull request";
	return null;
}

/** Issue numbers a pull request description names. Only hints: state confirms them. */
export function prCandidates(body) {
	const found = new Set();
	for (const m of String(body ?? "").matchAll(/(?:tracking issue:?|closes|refs|fixes)\s+#(\d+)/gi)) found.add(Number(m[1]));
	return [...found];
}

/** True if any string in `value` equals `url`. */
function mentions(value, url) {
	if (typeof value === "string") return value === url;
	if (value && typeof value === "object") return Object.values(value).some((v) => mentions(v, url));
	return false;
}

/** The task state references the pull request: an output (`pr`, `spec_pr`, …) is its URL. */
export const stateReferences = (state, url) => mentions(state?.outputs, url);

const api = (token) => (path) =>
	fetch(`https://api.github.com/${path}`, {
		headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" },
	});

async function taskState(get, repo, number) {
	const r = await get(`repos/${repo}/issues/${number}/comments?per_page=100`);
	if (!r.ok) throw new Error(`comments of #${number}: ${r.status}`);
	return readState(await r.json())?.state ?? null;
}

/**
 * The tracking issue whose task owns pull request `pr`, or null. A description
 * candidate counts only if the task state names the PR, or a session row exists
 * and a bot opened it; else the newest open issues are scanned for the PR URL.
 */
export async function taskForPullRequest(env, repo, pr, get) {
	for (const n of prCandidates(pr.body)) {
		const r = await get(`repos/${repo}/issues/${n}`);
		if (!r.ok) continue;
		const issue = await r.json();
		if (issue.pull_request || issue.state !== "open") continue;
		const state = await taskState(get, repo, n);
		let ok = stateReferences(state, pr.html_url);
		if (!ok && pr.user?.type === "Bot")
			ok = Boolean(await env.DB.prepare("SELECT 1 AS x FROM sessions WHERE repo = ? AND tracking_issue = ?").bind(repo.toLowerCase(), n).first());
		if (ok) return state?.stopped ? null : n;
	}
	const r = await get(`repos/${repo}/issues?state=open&per_page=${SCAN}`);
	if (!r.ok) throw new Error(`open issues: ${r.status}`);
	const issues = (await r.json()).filter((i) => !i.pull_request).slice(0, SCAN);
	const states = await Promise.all(issues.map((i) => taskState(get, repo, i.number).catch(() => null)));
	const at = states.findIndex((s) => stateReferences(s, pr.html_url));
	return at < 0 || states[at].stopped ? null : issues[at].number;
}

/** An approval counts only with a body or line comments. */
async function hasContent(r, get, repo, pr) {
	if (r.state?.toLowerCase() !== "approved" || r.body?.trim()) return true;
	const c = await get(`repos/${repo}/pulls/${pr}/reviews/${r.id}/comments?per_page=1`);
	return c.ok && (await c.json()).length > 0;
}

export async function handleReview(env, p, delivery) {
	const why = ignoreReview(p);
	if (why) return text(`ignored: ${why}`);
	const { review: r, pull_request: pr } = p;
	const repo = p.repository.full_name.toLowerCase();
	const id = delivery ?? `review:${r.id}`;
	if (!(await firstDelivery(env, id))) return text("duplicate");
	try {
		const installed = await env.DB.prepare("SELECT 1 AS x FROM installations WHERE repo = ?").bind(repo).first();
		if (!installed) return text("ignored: not installed");
		const get = api((await githubAuth(env, repo)).token);
		if (!(await hasContent(r, get, repo, pr.number))) return text("ignored: empty approval");
		const issue = await taskForPullRequest(env, repo, pr, get);
		if (!issue) return text("ignored: no task");
		const res = await sendDispatch(env, "github-review", {
			issue, pr: pr.number, review: r.id, reviewer: r.user.login, state: r.state, repo,
		}, repo);
		if (!res.ok) throw new Error(`dispatch ${res.status}`);
		return text("dispatched", 202);
	} catch (e) {
		console.log(`review ${r.id}: ${e.message}`);
		await forgetDelivery(env, id);
		return text("dispatch failed", 502);
	}
}
