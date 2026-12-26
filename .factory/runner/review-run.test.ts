// The review stage's pieces: which diff it picks in a real git repository, what a blueprint may set, and
// the limits on its run. The whole stage is in review-loop.test.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { blocks } from "./hooks/block-merge.ts";
import { hideTokens, reviewDiff, reviewEnv } from "./review-run.ts";
import { buildPrompt, claudeArgs, loadFactory } from "./run-stage.ts";
import { runLimit } from "./gates.ts";
import type { TaskState } from "./schemas/state.ts";

const defaults = join(import.meta.dirname, "..");
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`));

// ---------- the diff ----------

/** A repository with `main` and a branch `pr` from it. */
function repository() {
	const dir = tmp("review-git");
	const git = (...args: string[]): string => {
		const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
		assert.equal(r.status, 0, r.stderr);
		return r.stdout.trim();
	};
	const commit = (files: Record<string, string>): string => {
		for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
		git("add", "-A");
		git("commit", "-q", "-m", "x");
		return git("rev-parse", "HEAD");
	};
	const lines = (n: number, change: Record<number, string> = {}) => Array.from({ length: n }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join("\n");
	git("init", "-q", "-b", "main");
	commit({ "a.ts": lines(30), "main-only.ts": "1\n" });
	git("checkout", "-q", "-b", "pr");
	const diff = (last: string | null) => reviewDiff(dir, { mergeBase: git("merge-base", "main", "pr"), head: git("rev-parse", "pr"), last });
	return { git, commit, lines, diff };
}

test("diff: the first review covers the whole pull request from its merge base", () => {
	const r = repository();
	const base = r.git("rev-parse", "main");
	r.commit({ "a.ts": r.lines(30, { 2: "changed" }) });
	r.commit({ "b c.ts": "new\n" });
	r.git("checkout", "-q", "main");
	r.commit({ "main-only.ts": "2\n" });
	const d = r.diff(null);
	assert.deepEqual([d.full, d.base, d.files], [true, base, ["a.ts", "b c.ts"]]);
	assert.match(d.text, /\+changed/);
	assert.doesNotMatch(d.text, /main-only/);
});

test("diff: a later review covers only the new commits", () => {
	const r = repository();
	const last = r.commit({ "a.ts": r.lines(30, { 2: "first" }) });
	r.commit({ "b.ts": "second\n" });
	const d = r.diff(last);
	assert.deepEqual([d.full, d.base, d.files], [false, last, ["b.ts"]]);
	assert.match(d.text, /\+second/);
	assert.doesNotMatch(d.text, /first/);
});

test("diff: a merge from the base branch adds none of its files", () => {
	const r = repository();
	const last = r.commit({ "a.ts": r.lines(30, { 2: "first" }) });
	r.git("checkout", "-q", "main");
	r.commit({ "main-only.ts": "2\n", "other.ts": "3\n" });
	r.git("checkout", "-q", "pr");
	r.git("merge", "-q", "main", "-m", "merge");
	assert.deepEqual(r.diff(last), { base: last, full: false, files: [], text: "" });
	r.commit({ "a.ts": r.lines(30, { 2: "first", 9: "second" }) });
	const d = r.diff(last);
	assert.deepEqual([d.full, d.files], [false, ["a.ts"]]);
	assert.match(d.text, /\+second/);
	assert.doesNotMatch(d.text, /main-only|other\.ts/);
});

test("diff: a rebase, or a last commit that can't be read, brings the whole pull request back", () => {
	const r = repository();
	const last = r.commit({ "a.ts": r.lines(30, { 2: "first" }) });
	r.git("checkout", "-q", "main");
	r.commit({ "main-only.ts": "2\n" });
	r.git("checkout", "-q", "pr");
	r.git("rebase", "-q", "main");
	const d = r.diff(last);
	assert.deepEqual([d.full, d.base, d.files], [true, r.git("rev-parse", "main"), ["a.ts"]]);
	assert.equal(r.diff("0".repeat(40)).full, true);
});

test("diff: no new commits is an empty diff, not a full one", () => {
	const r = repository();
	const last = r.commit({ "a.ts": "x\n" });
	assert.deepEqual(r.diff(last), { base: last, full: false, files: [], text: "" });
});

// ---------- the blueprint ----------

function load(blueprint: string, files: Record<string, string> = {}) {
	const dir = tmp("factory");
	for (const [path, text] of Object.entries({ "factory.yaml": `name: mine\nblueprint:\n${blueprint}`, ...files })) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
	return loadFactory(dir, defaults);
}

test("blueprint: both presets have a review, and one setting changes only itself", () => {
	const p = load("  preset: pipeline\n").reviews?.review;
	assert.deepEqual([p?.next, p?.config.fix, p?.config.lenses.length, p?.settings.model], ["handoff", "implement", 4, "opus"]);
	assert.ok(p?.lenses.every((l) => l.text.length > 100));
	const b = load("  preset: bare\n").reviews?.review;
	assert.deepEqual([b?.next, b?.config.fix], ["end", "bare"]);
	const mine = load("  stages: { review: { review: { max_rounds: 1 } } }\n");
	assert.deepEqual(mine.reviews?.review?.config, { ...p?.config, max_rounds: 1 });
	assert.equal(mine.factory.blueprint?.stages?.review?.budget_usd, 10);
});

test("blueprint: a repository's own stage named review stays its own", () => {
	const def = load("  stages: { implement: { to: review }, review: { prompt: Look at it., to: handoff } }\n");
	assert.deepEqual(def.reviews, {});
	assert.deepEqual(def.factory.blueprint?.stages?.review, { prompt: "Look at it.", to: "handoff" });
	// Changing only the prompt keeps the preset's review.
	assert.equal(load("  stages: { review: { prompt: Mine. } }\n").reviews?.review?.prompt, "Mine.");
});

test("blueprint: a repository can replace a lens, and add one", () => {
	const def = load("  stages: { review: { review: { lenses: [security, speed] } } }\n", { "lenses/security.md": "Mine.", "lenses/speed.md": "Slow queries." });
	assert.deepEqual(def.reviews?.review?.lenses, [{ name: "security", text: "Mine." }, { name: "speed", text: "Slow queries." }]);
});

test("blueprint: a review that can't work fails at the start and names the setting", () => {
	const bad = (review: string, to = "") => () => load(`  stages: { review: { review: { ${review} }${to && `, to: ${to}`} } }\n`);
	assert.throws(bad("quorum: 4"), /blueprint\.stages\.review\.review\.quorum is 4, above its 3 verifiers/);
	assert.throws(bad("lenses: [speed]"), /review\.lenses names "speed", but there is no lenses\/speed\.md/);
	assert.throws(bad("fix: spec"), /review\.fix is "spec", which isn't in blueprint\.stages\.review\.to/);
	assert.throws(bad("fix: false"), /blueprint\.stages\.review\.to must hold exactly one route when review\.fix is false/);
	assert.throws(bad("nits: false", "implement"), /must hold exactly one route besides review\.fix/);
	assert.throws(bad("nits: false", "[{ stage: implement }, { stage: handoff, gate: approval }]"), /to has a gate/);
	assert.throws(bad("max_rounds: 6"), /max_rounds/);
	assert.throws(bad("lenses: [../security]"), /lenses/);
	assert.equal(load("  stages: { review: { review: { fix: false }, to: handoff } }\n").reviews?.review?.next, "handoff");
});

test("a run's limit is the smaller of the stage's and what's left of the task's budget", () => {
	assert.equal(runLimit(null, undefined), null);
	assert.equal(runLimit(null, 3), 3);
	assert.equal(runLimit(10, 3), 3);
	assert.equal(runLimit(1.5, 3), 1.5);
	assert.equal(runLimit(1.5, undefined), 1.5);
});

// ---------- the other stages' prompts ----------

const task: TaskState = { issue: 7, request: "fix it", outputs: {}, thread: [] };

test("with review off, bare's prompt and claude arguments are the same as without the stage", () => {
	const def = load("  preset: bare\n");
	const stage = def.factory.blueprint?.stages?.bare ?? {};
	const without = { ...def, factory: { ...def.factory, blueprint: { ...def.factory.blueprint, stages: { bare: stage } } } };
	const prompt = buildPrompt(def, "bare", stage, task);
	assert.equal(prompt, buildPrompt(without, "bare", stage, task));
	assert.doesNotMatch(prompt, /reviews the pull request|ready: `true`/);
	assert.deepEqual(claudeArgs(prompt, "", { model: "opus", effort: null }).slice(4), ["--permission-mode", "bypassPermissions", "--settings", join(import.meta.dirname, "hooks/settings.json"), "--output-format", "stream-json", "--verbose", "--forward-subagent-text"]);
});

test("a stage that routes to a review is told to leave a draft and say when it is ready", () => {
	const def = load("  preset: bare\n  stages: { bare: { to: review } }\n");
	const prompt = buildPrompt(def, "bare", def.factory.blueprint?.stages?.bare ?? {}, task);
	assert.match(prompt, /don't mark it ready yourself: leave a draft a draft\. Output `ready: true`/);
	assert.match(prompt, /\nready: `true` when/);
	assert.doesNotMatch(prompt, /Bugs to fix/);
});

test("a stage that gets bugs back is told to fix them together and answer for each", () => {
	const def = load("  preset: pipeline\n");
	const found = { pr: "p", head: "h", rounds: 1, status: "open_bugs", fixed: 0, nits: 0, pre_existing: 0, url: null, open_bugs: [{ id: "r1-1", lens: "rules", severity: "low", file: "a", line: 1, title: "t", detail: "d", votes_real: 2, votes: 3, review_id: "x", seq: 1 }] };
	const prompt = buildPrompt(def, "implement", def.factory.blueprint?.stages?.implement ?? {}, { ...task, outputs: { review: found } });
	assert.match(prompt, /## Bugs to fix\n\nThis run is a fix round\. `review` confirmed 1 bug /);
	assert.match(prompt, /\nfixes: a list with one entry per bug/);
	assert.doesNotMatch(buildPrompt(def, "handoff", def.factory.blueprint?.stages?.handoff ?? {}, { ...task, outputs: { review: found } }), /Bugs to fix/);
});

// ---------- limits on the run ----------

test("the review's environment has no token, no OIDC and no git credentials", () => {
	const env = reviewEnv(
		{ PATH: "/bin", GH_TOKEN: "a", GITHUB_TOKEN: "b", GH_ENTERPRISE_TOKEN: "c", ACTIONS_ID_TOKEN_REQUEST_URL: "d", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "e", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "f", GIT_CONFIG_VALUE_0: "g", GIT_ASKPASS: "h", CLAUDE_CODE_OAUTH_TOKEN: "needed" },
		{ hooks: "/hooks", gitConfig: "/empty" },
	);
	assert.deepEqual(env, {
		PATH: "/bin", CLAUDE_CODE_OAUTH_TOKEN: "needed", GIT_CONFIG_GLOBAL: "/empty", GIT_TERMINAL_PROMPT: "0", FEANOR_REVIEW: "1", FEANOR_HOOKS_DIR: "/hooks",
		CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "1800000", CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
	});
});

test("the files that hold tokens are away while a review runs, and come back", () => {
	const dir = tmp("tokens");
	mkdirSync(join(dir, "feanor-traces"));
	const files = [join(dir, "feanor-gh-token"), join(dir, "feanor-traces/held-tokens")];
	for (const f of files) writeFileSync(f, "ghs_x\n");
	const restore = hideTokens({ RUNNER_TEMP: dir, FACTORY_ARTIFACTS: "x" });
	assert.deepEqual(files.map((f) => existsSync(f)), [false, false]);
	restore();
	restore();
	assert.deepEqual(files.map((f) => readFileSync(f, "utf8")), ["ghs_x\n", "ghs_x\n"]);
	hideTokens({})();
});

test("during a review the hook blocks every push and every gh command", () => {
	const ctx = { defaultBranch: "main", currentBranch: () => "feature" };
	for (const c of [
		"git push", "git push origin feature", "git -C ../head push origin feature", "git --git-dir /x/.git push origin feature", "git -c credential.helper= push origin feature",
		"cd ../head && git push -f origin HEAD:x", "bash -c 'git push origin feature'", "bash -lc 'git push origin feature'", "if true; then git push origin feature; fi", "git subtree push --prefix x origin y", "git send-pack origin", "git -c alias.p=push p origin feature",
		"gh pr view 1", "gh api repos/o/r", "GH_TOKEN=x gh auth status", "echo $(gh pr diff 1)", "for i in 1; do gh pr view $i; done",
	]) {
		assert.equal(blocks(c, ctx, true), true, c);
	}
	for (const c of ["git log --grep push", "git -C ../head show HEAD:a.ts", "git diff main feature", "git stash list", "grep -rn gh .", "cat push.ts"]) assert.equal(blocks(c, ctx, true), false, c);
	// Outside a review, a push to a branch and `gh` are allowed as before.
	for (const c of ["git push origin feature", "gh pr view 1", "git --git-dir /x/.git push origin feature"]) assert.equal(blocks(c, ctx), false, c);
	for (const c of ["bash -lc 'gh pr merge 1'", "if true; then gh pr merge 1; fi", "git --git-dir /x/.git push origin main"]) assert.equal(blocks(c, ctx), true, c);
});
