// The setup pull request (specs/add-a-project.md, behavior 6): it adds the caller workflow and a
// starter `.factory/factory.yaml` from the template, only where the default branch has none, and the
// console merges it with the App's token once nothing blocks the merge.
import type * as z from "zod";
import { parse } from "../../runner/schemas/parse.ts";
import { githubAuth } from "./config.ts";
import { StatusError } from "./errors.ts";
import { ErrorBody } from "./schemas/github.ts";
import {
	BranchRules,
	CreatedRef,
	GitBlob,
	GitCommit,
	GitObject,
	GitRef,
	GitTree,
	MergeablePullRequest,
	MergeResult,
	OpenedPullRequest,
	OpenPullRequests,
	PullRequestFiles,
	RepoSettings,
} from "./schemas/github.ts";
import type { Access } from "./types/access.ts";
import type { AuthFn } from "./types/config.ts";
import type { Env } from "./types/env.ts";
import type { SetupFile, SetupPullRequest, SetupState } from "./types/projects.ts";

const GH = { Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" };
const RAW = "application/vnd.github.raw+json";
const API = "https://api.github.com";
export const SETUP_BRANCH = "feanor/setup-";

// Setup writes two files: the caller and a starter factory.yaml. Everything else comes
// from Feanor at the version the caller pins. Keys are the target paths.
export const SETUP_FILES: Record<string, string> = {
	".github/workflows/factory.yml": ".factory/templates/factory-caller.yml",
	".factory/factory.yaml": ".factory/templates/factory.yaml",
};
const CALLER = ".github/workflows/factory.yml";

/** A GitHub error with its status and GitHub's message, never the token. */
async function failure(r: Response, what: string): Promise<StatusError> {
	const detail = await r.text().catch(() => "");
	let msg: unknown = detail;
	try {
		msg = ErrorBody.parse(JSON.parse(detail)).message ?? detail;
	} catch {}
	return new StatusError(r.status, `${what}: GitHub ${r.status}: ${String(msg).slice(0, 200)}`);
}

/** Calls to the GitHub API with `token` (or none), each response checked with its schema. */
function github(token: string | null) {
	const headers = { ...GH, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
	const call = async (path: string, init: RequestInit = {}, accept?: string) => {
		const url = path.startsWith("https://") ? path : `${API}${path}`;
		const r = await fetch(url, {
			...init,
			headers: { ...headers, ...(accept ? { Accept: accept } : {}), ...(init.body ? { "Content-Type": "application/json" } : {}) },
		});
		if (!r.ok) throw await failure(r, `${init.method ?? "GET"} ${path}`);
		return r;
	};
	return {
		get: async <S extends z.ZodType>(schema: S, path: string): Promise<z.infer<S>> =>
			parse(schema, await (await call(path)).json(), `GitHub ${path}`),
		raw: async (path: string): Promise<string> => (await call(path, {}, RAW)).text(),
		send: async <S extends z.ZodType>(schema: S, method: string, path: string, body: unknown): Promise<z.infer<S>> =>
			parse(schema, await (await call(path, { method, body: JSON.stringify(body) })).json(), `GitHub ${path}`),
		/** The raw response, for callers that read the status themselves. */
		response: (path: string, init: RequestInit) =>
			fetch(`${API}${path}`, { ...init, headers: { ...headers, "Content-Type": "application/json" } }),
	};
}
type GitHub = ReturnType<typeof github>;

/** The paths on `branch` of `repo`. */
async function pathsOn(g: GitHub, repo: string, branch: string): Promise<{ base: string; tree: string; paths: Set<string> }> {
	const base = await g.get(GitRef, `/repos/${repo}/git/ref/heads/${branch}`);
	const commit = await g.get(GitCommit, `/repos/${repo}/git/commits/${base.object.sha}`);
	const tree = await g.get(GitTree, `/repos/${repo}/git/trees/${commit.tree.sha}?recursive=1`);
	return { base: base.object.sha, tree: commit.tree.sha, paths: new Set(tree.tree.map((e) => e.path)) };
}

/**
 * The template's version of each of `paths`, written for `repo`: `factory.yaml` points at it, and the
 * caller carries `relayUrl` when one is given. Read from TEMPLATE_REPO at TEMPLATE_REF.
 */
export async function templateFiles(env: Env, access: Access, paths: string[], repo: string, relayUrl?: string): Promise<Record<string, string>> {
	const tpl = env.TEMPLATE_REPO || "Jopgood/feanor";
	const ref = env.TEMPLATE_REF || "main";
	// Signed-in reads: GitHub allows 60 anonymous API calls an hour per IP, and Workers share IPs.
	// Use TEMPLATE_TOKEN, else the App's token when it's installed on the template repo.
	const readToken = env.TEMPLATE_TOKEN || (await githubAuth(env, access, tpl).then((a) => a.token, () => null));
	const g = github(readToken);
	const tree = await g.get(GitTree, `/repos/${tpl}/git/trees/${ref}?recursive=1`);
	const out: Record<string, string> = {};
	await Promise.all(
		paths.map(async (path) => {
			const src = tree.tree.find((e) => e.type === "blob" && e.path === SETUP_FILES[path]);
			if (!src?.sha) throw new Error(`${tpl} has no ${SETUP_FILES[path]} at ${ref}`);
			const b = await g.get(GitBlob, `/repos/${tpl}/git/blobs/${src.sha}`);
			let content = Buffer.from(b.content, "base64").toString("utf8");
			if (path === ".factory/factory.yaml") content = pointAt(content, repo);
			if (path === CALLER && relayUrl) content = withRelayUrl(content, relayUrl);
			out[path] = content;
		}),
	);
	return out;
}

/**
 * Opens a pull request on `repo` adding the caller workflow and a starter `.factory/factory.yaml`.
 * Skips any path already on the default branch and never overwrites. The caller passes `relayUrl`
 * as the `relay-url` input. Returns the pull request, or null when both already exist.
 */
export async function openTemplatePr(
	env: Env,
	access: Access,
	repo: string,
	relayUrl: string,
	auth: AuthFn = githubAuth,
): Promise<{ url: string; number: number } | null> {
	const { token } = await auth(env, access, repo);
	const g = github(token);
	const info = await g.get(RepoSettings, `/repos/${repo}`);
	const head = await pathsOn(g, repo, info.default_branch);
	const missing = Object.keys(SETUP_FILES).filter((p) => !head.paths.has(p));
	if (!missing.length) return null;

	const files = await templateFiles(env, access, missing, repo, relayUrl);
	const entries = missing.map((path) => ({ path, mode: "100644", type: "blob", content: files[path] ?? "" }));
	const branch = `${SETUP_BRANCH}${Date.now().toString(36)}`;
	const newTree = await g.send(GitObject, "POST", `/repos/${repo}/git/trees`, { base_tree: head.tree, tree: entries });
	const made = await g.send(GitObject, "POST", `/repos/${repo}/git/commits`, { message: "Add the Feanor factory", tree: newTree.sha, parents: [head.base] });
	await g.send(CreatedRef, "POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: made.sha });
	const pr = await g.send(OpenedPullRequest, "POST", `/repos/${repo}/pulls`, {
		title: "Add the Feanor factory",
		head: branch,
		base: info.default_branch,
		body: `Adds ${entries.map((e) => "`" + e.path + "`").join(" and ")}. Nothing else changes, and existing files are never overwritten. The workflow calls Feanor's factory at a version tag, so upgrades need no change here.\n\nAfter merging, add \`CLAUDE_CODE_OAUTH_TOKEN\` or \`ANTHROPIC_API_KEY\` as an Actions secret, then mention Feanor on a Linear issue.`,
	});
	return { url: pr.html_url, number: pr.number };
}

/** Points the template blueprint's `repositories` at the target repo. */
export function pointAt(yaml: string, repo: string): string {
	const [owner, name] = repo.split("/");
	return yaml.replace(/^repositories:\n(?:  .*\n)+/m, `repositories:\n  - owner: ${owner}\n    name: ${name}\n`);
}

/**
 * Fills in the caller's `relay-url`: the template carries it commented out under the job, so a
 * caller copied by hand keeps working on its variable. Only an http(s) origin is written.
 */
export function withRelayUrl(yaml: string, relayUrl: string): string {
	const url = new URL(relayUrl);
	if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`not a web address: ${relayUrl}`);
	const value = JSON.stringify(url.origin); // a double-quoted YAML string
	const commented = /^([ \t]*)#[ \t]*with:[ \t]*\n\1#[ \t]*relay-url:.*$/m;
	if (commented.test(yaml)) return yaml.replace(commented, (_, indent: string) => `${indent}with:\n${indent}  relay-url: ${value}`);
	return yaml.replace(/^([ \t]*relay-url:).*$/m, `$1 ${value}`);
}

// ---------- state and merge (the console) ----------

/** Why `pr` can't merge, from its `mergeable_state` and the default branch's rules; empty when it can. */
export function mergeBlockers(
	pr: Pick<MergeablePullRequest, "state" | "merged" | "draft" | "mergeable_state">,
	rules: BranchRules,
): string[] {
	if (pr.merged) return [];
	if (pr.state !== "open") return ["The pull request is closed."];
	const state = pr.mergeable_state ?? "unknown";
	// unstable: only checks that aren't required are failing; has_hooks: it can merge.
	if (state === "clean" || state === "unstable" || state === "has_hooks") return [];
	if (state === "draft" || pr.draft) return ["The pull request is a draft."];
	if (state === "dirty") return ["The pull request has merge conflicts."];
	if (state === "behind") return ["The branch is behind the default branch, and a rule requires it to be up to date."];
	if (state === "unknown") return ["GitHub is still working out whether it can merge. Check again in a moment."];
	const out = new Set<string>();
	for (const r of rules) {
		const p = r.parameters ?? {};
		if (r.type === "required_status_checks") {
			const names = (p.required_status_checks ?? []).map((c) => c.context);
			out.add(names.length ? `Required checks must pass: ${names.join(", ")}.` : "Required checks must pass.");
		}
		if (r.type === "pull_request") {
			const n = p.required_approving_review_count ?? 0;
			if (n > 0) out.add(`It needs ${n} approving review${n === 1 ? "" : "s"}.`);
			if (p.require_code_owner_review) out.add("It needs a review from a code owner.");
		}
		if (r.type === "merge_queue") out.add("The default branch uses a merge queue: merge it on GitHub.");
		if (r.type === "required_deployments") out.add("Required deployments must succeed first.");
	}
	return out.size ? [...out] : ["A branch rule or protection blocks the merge."];
}

/** The default branch's rules; a repository without rules, or a read that fails, has none. */
const rulesOf = (g: GitHub, repo: string, branch: string): Promise<BranchRules> =>
	g.get(BranchRules, `/repos/${repo}/rules/branches/${encodeURIComponent(branch)}`).catch(() => []);

/** A file's text at `ref`, or null when it can't be read. */
const textAt = (g: GitHub, repo: string, path: string, ref: string): Promise<string | null> =>
	g.raw(`/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`).catch(() => null);

/**
 * The setup step's state: which setup files the default branch has (an existing one is returned
 * read-only, with the template's version beside it), and the newest open `feanor/setup-*` pull
 * request with its files and what blocks its merge.
 */
export async function setupPrState(env: Env, access: Access, repo: string, relayUrl?: string, auth: AuthFn = githubAuth): Promise<SetupState> {
	const { token } = await auth(env, access, repo);
	const g = github(token);
	const info = await g.get(RepoSettings, `/repos/${repo}`);
	const head = await pathsOn(g, repo, info.default_branch);
	const paths = Object.keys(SETUP_FILES);
	const kept = paths.filter((p) => head.paths.has(p));
	const template = kept.length ? await templateFiles(env, access, kept, repo, relayUrl).catch(() => ({}) as Record<string, string>) : {};
	const files: SetupFile[] = await Promise.all(
		paths.map(async (path) => {
			const exists = head.paths.has(path);
			return {
				path,
				exists,
				content: exists ? await textAt(g, repo, path, info.default_branch) : null,
				template: exists ? (template[path] ?? null) : null,
			};
		}),
	);
	const done = files.every((f) => f.exists);
	return { done, defaultBranch: info.default_branch, files, pr: done ? null : await openSetupPr(g, repo, info.default_branch) };
}

async function openSetupPr(g: GitHub, repo: string, base: string): Promise<SetupPullRequest | null> {
	const open = (await g.get(OpenPullRequests, `/repos/${repo}/pulls?state=open&per_page=100`))
		.filter((p) => p.head.ref.startsWith(SETUP_BRANCH))
		.sort((a, b) => b.number - a.number)[0];
	if (!open) return null;
	const [pr, changed, rules] = await Promise.all([
		g.get(MergeablePullRequest, `/repos/${repo}/pulls/${open.number}`),
		g.get(PullRequestFiles, `/repos/${repo}/pulls/${open.number}/files?per_page=100`),
		rulesOf(g, repo, base),
	]);
	return {
		number: pr.number,
		title: pr.title,
		url: pr.html_url,
		branch: pr.head.ref,
		mergeableState: pr.mergeable_state ?? "unknown",
		files: await Promise.all(
			changed.map(async (f) => ({
				path: f.filename,
				status: f.status ?? "modified",
				content: f.status === "removed" ? null : await textAt(g, repo, f.filename, pr.head.sha ?? pr.head.ref),
			})),
		),
		blockers: mergeBlockers(pr, rules),
	};
}

/** Squash when the repository allows it, else a merge commit, else rebase. */
export function mergeMethod(s: { allow_squash_merge?: boolean | undefined; allow_merge_commit?: boolean | undefined; allow_rebase_merge?: boolean | undefined }): string {
	if (s.allow_squash_merge !== false) return "squash";
	if (s.allow_merge_commit !== false) return "merge";
	return "rebase";
}

/**
 * Merges setup pull request `number` with the App's token, after checking it is one and that
 * nothing blocks it. A merge GitHub refuses (405 or 409) is a 409 with GitHub's message.
 */
export async function mergeSetupPr(env: Env, access: Access, repo: string, number: number, auth: AuthFn = githubAuth): Promise<{ merged: true; sha: string | null }> {
	const { token } = await auth(env, access, repo);
	const g = github(token);
	const [info, pr] = await Promise.all([
		g.get(RepoSettings, `/repos/${repo}`),
		g.get(MergeablePullRequest, `/repos/${repo}/pulls/${number}`),
	]);
	if (!pr.head.ref.startsWith(SETUP_BRANCH)) throw new StatusError(400, `#${number} is not a Feanor setup pull request.`);
	if (pr.merged) return { merged: true, sha: null };
	const blockers = mergeBlockers(pr, await rulesOf(g, repo, info.default_branch));
	if (blockers.length) throw new StatusError(409, blockers.join(" "));
	const r = await g.response(`/repos/${repo}/pulls/${number}/merge`, {
		method: "PUT",
		body: JSON.stringify({ merge_method: mergeMethod(info), sha: pr.head.sha }),
	});
	if (r.status === 405 || r.status === 409) {
		const e = await failure(r, "Merge");
		throw new StatusError(409, e.message);
	}
	if (!r.ok) throw await failure(r, "Merge");
	const done = parse(MergeResult, await r.json(), `GitHub merge of #${number}`);
	return { merged: true, sha: done.sha ?? null };
}
