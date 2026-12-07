import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { StatusError } from "./errors.ts";
import { mergeBlockers, mergeMethod, mergeSetupPr, openTemplatePr, pointAt, setupPrState, withRelayUrl } from "./setup-pr.ts";
import { d1, mockFetch, sentJson } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import type { AuthFn } from "./types/config.ts";

const auth: AuthFn = async (_env, repo) => ({ repo, token: "ghs" });
const env = (): TestEnv => ({ DB: d1(), TEMPLATE_TOKEN: "tpl" });

const CALLER = `jobs:
  factory:
    uses: Jopgood/feanor/.github/workflows/factory.yml@v1
    secrets: inherit
    # The Feanor control plane. "Add a project" in the console fills this in;
    # a FEANOR_RELAY_URL repository variable wins over it.
    # with:
    #   relay-url: https://your-feanor-worker.example
`;
const TEMPLATE: Record<string, string> = {
	".factory/templates/factory.yaml": "name: F\nrepositories:\n  - owner: Jopgood\n    name: feanor\n",
	".factory/templates/factory-caller.yml": CALLER,
};

interface Call {
	method: string;
	url: string;
	body: { tree?: { path: string; content: string }[]; merge_method?: string; sha?: string } | undefined;
}

interface Repo {
	/** Paths on the default branch, with their contents. */
	files?: Record<string, string>;
	pulls?: { number: number; title: string; html_url: string; head: { ref: string } }[];
	pr?: Record<string, unknown>;
	rules?: unknown[];
	merge?: Response;
	settings?: Record<string, unknown>;
}

/** A fake GitHub with o/r and the template repo; returns the calls it saw. */
function fakeGitHub(t: TestContext, repo: Repo = {}): Call[] {
	const calls: Call[] = [];
	const files = repo.files ?? {};
	mockFetch(t, (u, init) => {
		const method = init.method ?? "GET";
		calls.push({ method, url: u, body: sentJson<Call["body"]>(init) });
		const path = u.replace("https://api.github.com", "");
		if (path.startsWith("/repos/Jopgood/feanor/git/trees/"))
			return Response.json({ tree: Object.keys(TEMPLATE).map((p) => ({ path: p, type: "blob", sha: `sha:${p}` })) });
		const blob = /git\/blobs\/sha:(.+)$/.exec(path);
		if (blob) return Response.json({ content: Buffer.from(TEMPLATE[blob[1] ?? ""] ?? "").toString("base64") });
		if (path === "/repos/o/r") return Response.json({ default_branch: "main", ...repo.settings });
		if (path === "/repos/o/r/git/ref/heads/main") return Response.json({ object: { sha: "base" } });
		if (path === "/repos/o/r/git/commits/base") return Response.json({ tree: { sha: "basetree" } });
		if (path.startsWith("/repos/o/r/git/trees/basetree")) return Response.json({ tree: Object.keys(files).map((p) => ({ path: p, type: "blob" })) });
		const content = /^\/repos\/o\/r\/contents\/(.+)\?ref=(.+)$/.exec(path);
		if (content) {
			const [, p = "", ref] = content;
			if (ref === "main") return files[p] === undefined ? new Response("", { status: 404 }) : new Response(files[p]);
			return new Response(`${p} on ${ref}`);
		}
		if (method === "POST" && path === "/repos/o/r/git/trees") return Response.json({ sha: "newtree" });
		if (method === "POST" && path === "/repos/o/r/git/commits") return Response.json({ sha: "newcommit" });
		if (method === "POST" && path === "/repos/o/r/git/refs") return Response.json({});
		if (method === "POST" && path === "/repos/o/r/pulls") return Response.json({ html_url: "https://github.com/o/r/pull/7", number: 7 });
		if (path.startsWith("/repos/o/r/pulls?state=open")) return Response.json(repo.pulls ?? []);
		if (/^\/repos\/o\/r\/pulls\/\d+\/files/.test(path)) return Response.json([{ filename: ".github/workflows/factory.yml", status: "added" }]);
		if (method === "PUT" && /^\/repos\/o\/r\/pulls\/\d+\/merge$/.test(path)) return repo.merge ?? Response.json({ merged: true, sha: "merged" });
		if (/^\/repos\/o\/r\/pulls\/\d+$/.test(path)) return Response.json(repo.pr ?? {});
		if (path === "/repos/o/r/rules/branches/main") return Response.json(repo.rules ?? []);
		throw new Error(`unexpected fetch ${method} ${u}`);
	});
	return calls;
}

const posted = (calls: Call[], suffix: string) => calls.find((c) => c.method === "POST" && c.url.endsWith(suffix))?.body;

// ---------- opening the pull request ----------

test("the setup pull request adds both files when neither exists, with the relay URL in the caller", async (t) => {
	const calls = fakeGitHub(t);
	const pr = await openTemplatePr(env(), "o/r", "https://feanor.example.workers.dev", auth);
	assert.deepEqual(pr, { url: "https://github.com/o/r/pull/7", number: 7 });
	const tree = posted(calls, "/git/trees")?.tree ?? [];
	assert.deepEqual(tree.map((e) => e.path), [".github/workflows/factory.yml", ".factory/factory.yaml"]);
	assert.match(tree[0]?.content ?? "", /\n {4}with:\n {6}relay-url: "https:\/\/feanor\.example\.workers\.dev"\n/);
	assert.doesNotMatch(tree[0]?.content ?? "", /# with:/);
	assert.match(tree[1]?.content ?? "", /- owner: o\n {4}name: r\n/);
	// Everything written goes to o/r.
	assert.ok(calls.filter((c) => c.method !== "GET").every((c) => c.url.startsWith("https://api.github.com/repos/o/r/")));
});

test("the setup pull request adds only the missing file and never overwrites", async (t) => {
	const calls = fakeGitHub(t, { files: { ".factory/factory.yaml": "mine" } });
	await openTemplatePr(env(), "o/r", "https://feanor.example", auth);
	assert.deepEqual(posted(calls, "/git/trees")?.tree?.map((e) => e.path), [".github/workflows/factory.yml"]);
});

test("no pull request is opened when both files exist", async (t) => {
	const calls = fakeGitHub(t, { files: { ".factory/factory.yaml": "a", ".github/workflows/factory.yml": "b" } });
	assert.equal(await openTemplatePr(env(), "o/r", "https://feanor.example", auth), null);
	assert.equal(calls.filter((c) => c.method === "POST").length, 0);
});

test("without a relay URL the caller is the template as is (the /setup page)", async (t) => {
	const calls = fakeGitHub(t);
	await openTemplatePr(env(), "o/r", undefined, auth);
	assert.equal(posted(calls, "/git/trees")?.tree?.[0]?.content, CALLER);
});

test("withRelayUrl fills the commented placeholder, or replaces a value, with only the origin", () => {
	assert.match(withRelayUrl(CALLER, "https://w.example/path?x=1"), /^ {4}with:\n {6}relay-url: "https:\/\/w\.example"$/m);
	assert.equal(withRelayUrl("    with:\n      relay-url: old\n", "https://w.example"), '    with:\n      relay-url: "https://w.example"\n');
	assert.throws(() => withRelayUrl(CALLER, "javascript:alert(1)"), /not a web address/);
});

test("pointAt rewrites only the repositories block", () => {
	assert.equal(
		pointAt("a: 1\nrepositories:\n  - owner: A\n    name: b\nz: 2\n", "o/r"),
		"a: 1\nrepositories:\n  - owner: o\n    name: r\nz: 2\n",
	);
});

// ---------- state ----------

const SETUP_PR = { number: 7, title: "Add the Feanor factory", html_url: "https://github.com/o/r/pull/7", head: { ref: "feanor/setup-abc" } };
const openPr = (extra: Record<string, unknown> = {}) => ({ ...SETUP_PR, state: "open", head: { ref: "feanor/setup-abc", sha: "head" }, ...extra });

test("existing files are returned read-only beside the template's version", async (t) => {
	fakeGitHub(t, { files: { ".factory/factory.yaml": "name: Mine\n" } });
	const s = await setupPrState(env(), "o/r", "https://feanor.example", auth);
	assert.equal(s.done, false);
	const yaml = s.files.find((f) => f.path === ".factory/factory.yaml");
	assert.deepEqual(yaml, { path: ".factory/factory.yaml", exists: true, content: "name: Mine\n", template: "name: F\nrepositories:\n  - owner: o\n    name: r\n" });
	assert.deepEqual(s.files.find((f) => f.path === ".github/workflows/factory.yml"), { path: ".github/workflows/factory.yml", exists: false, content: null, template: null });
	assert.equal(s.pr, null);
});

test("the step is done when the default branch has both files", async (t) => {
	fakeGitHub(t, { files: { ".factory/factory.yaml": "a", ".github/workflows/factory.yml": "b" } });
	const s = await setupPrState(env(), "o/r", undefined, auth);
	assert.equal(s.done, true);
	assert.equal(s.pr, null);
});

test("the newest open setup pull request is shown with its files and blockers", async (t) => {
	fakeGitHub(t, {
		pulls: [{ ...SETUP_PR, number: 3, head: { ref: "feanor/setup-old" } }, SETUP_PR, { ...SETUP_PR, number: 9, head: { ref: "other" } }],
		pr: openPr({ mergeable_state: "blocked" }),
		rules: [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "test" }] } }],
	});
	const s = await setupPrState(env(), "o/r", undefined, auth);
	assert.equal(s.pr?.number, 7);
	assert.equal(s.pr?.mergeableState, "blocked");
	assert.deepEqual(s.pr?.files, [{ path: ".github/workflows/factory.yml", status: "added", content: ".github/workflows/factory.yml on head" }]);
	assert.deepEqual(s.pr?.blockers, ["Required checks must pass: test."]);
});

test("mergeable_state and branch rules map to blockers", () => {
	const pr = { state: "open", mergeable_state: "blocked" };
	assert.deepEqual(mergeBlockers({ ...pr, mergeable_state: "clean" }, [{ type: "required_status_checks" }]), []);
	assert.deepEqual(mergeBlockers({ ...pr, mergeable_state: "unstable" }, []), []);
	assert.deepEqual(mergeBlockers(pr, [{ type: "pull_request", parameters: { required_approving_review_count: 2, require_code_owner_review: true } }]), [
		"It needs 2 approving reviews.",
		"It needs a review from a code owner.",
	]);
	assert.deepEqual(mergeBlockers(pr, [{ type: "pull_request", parameters: { required_approving_review_count: 0 } }]), ["A branch rule or protection blocks the merge."]);
	assert.deepEqual(mergeBlockers(pr, [{ type: "merge_queue" }]), ["The default branch uses a merge queue: merge it on GitHub."]);
	assert.match(mergeBlockers({ ...pr, mergeable_state: "dirty" }, [])[0] ?? "", /conflicts/);
	assert.match(mergeBlockers({ ...pr, mergeable_state: "behind" }, [])[0] ?? "", /behind/);
	assert.match(mergeBlockers({ ...pr, mergeable_state: "unknown" }, [])[0] ?? "", /Check again/);
	assert.match(mergeBlockers({ ...pr, mergeable_state: "draft" }, [])[0] ?? "", /draft/);
	assert.deepEqual(mergeBlockers({ state: "closed" }, []), ["The pull request is closed."]);
});

test("the merge method prefers squash, then merge, then rebase", () => {
	assert.equal(mergeMethod({}), "squash");
	assert.equal(mergeMethod({ allow_squash_merge: false }), "merge");
	assert.equal(mergeMethod({ allow_squash_merge: false, allow_merge_commit: false }), "rebase");
});

// ---------- merge ----------

test("merging a clean setup pull request squashes it at the head it was checked at", async (t) => {
	const calls = fakeGitHub(t, { pr: openPr({ mergeable_state: "clean" }) });
	assert.deepEqual(await mergeSetupPr(env(), "o/r", 7, auth), { merged: true, sha: "merged" });
	const put = calls.find((c) => c.method === "PUT");
	assert.deepEqual(put?.body, { merge_method: "squash", sha: "head" });
});

test("a 405 merge response becomes a step error with GitHub's message", async (t) => {
	fakeGitHub(t, {
		pr: openPr({ mergeable_state: "clean" }),
		merge: Response.json({ message: "Required status check \"test\" is expected." }, { status: 405 }),
	});
	await assert.rejects(mergeSetupPr(env(), "o/r", 7, auth), (e: unknown) => {
		assert.ok(e instanceof StatusError);
		assert.equal(e.status, 409);
		assert.match(e.message, /GitHub 405: Required status check "test" is expected\./);
		return true;
	});
});

test("a blocked pull request isn't merged, and nor is one that isn't a setup pull request", async (t) => {
	const calls = fakeGitHub(t, { pr: openPr({ mergeable_state: "blocked" }), rules: [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }] });
	await assert.rejects(mergeSetupPr(env(), "o/r", 7, auth), (e: unknown) => e instanceof StatusError && e.status === 409 && /1 approving review\./.test(e.message));
	assert.equal(calls.filter((c) => c.method === "PUT").length, 0);
	t.mock.restoreAll();
	fakeGitHub(t, { pr: openPr({ mergeable_state: "clean", head: { ref: "feature", sha: "x" } }) });
	await assert.rejects(mergeSetupPr(env(), "o/r", 7, auth), (e: unknown) => e instanceof StatusError && e.status === 400);
});
