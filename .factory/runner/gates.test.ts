import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	approvalGiven,
	approvalMessage,
	budgetLeft,
	budgetMessage,
	budgetOptions,
	checkRules,
	detectMerge,
	globRegExp,
	isApproval,
	isStop,
	matchesAny,
	mergeMessage,
	overBudget,
	parseBudgetRaise,
	raiseTo,
	replyText,
	replyTo,
	ruleMessage,
} from "./gates.ts";
import { BLOCKED, blocks, commands } from "./hooks/block-merge.ts";
import { checkMerge, mergeBaseline } from "./merge-check.ts";
import type { MergedPull } from "./schemas/github.ts";
import type { PushContext } from "./types/gates.ts";

const on = (branch: string | null): PushContext => ({ defaultBranch: "main", currentBranch: () => branch });

test("commands splits a shell line into simple commands, quotes removed", () => {
	assert.deepEqual(commands(`cd x && gh pr merge 5 --squash; echo "a; b" | cat`), [
		["cd", "x"],
		["gh", "pr", "merge", "5", "--squash"],
		["echo", "a; b"],
		["cat"],
	]);
	assert.deepEqual(commands("echo $(git push origin main)"), [["echo", "$"], ["git", "push", "origin", "main"]]);
	assert.deepEqual(commands("gh pr \\\n  merge 1"), [["gh", "pr", "merge", "1"]]);
});

test("the hook blocks gh pr merge in every form", () => {
	for (const c of [
		"gh pr merge 12",
		"gh pr merge --squash --delete-branch",
		"gh pr merge --auto 12",
		"gh pr -R o/r merge 12",
		"/usr/bin/gh pr merge 12",
		"GH_TOKEN=x gh pr merge 12",
		"env GH_TOKEN=x gh pr merge 12",
		"git status && gh pr merge 12",
		"echo hi; gh pr merge 12",
		"bash -c 'gh pr merge 12'",
		'sh -c "cd /tmp && gh pr merge 12"',
		"(gh pr merge 12)",
		"echo `gh pr merge 12`",
	])
		assert.equal(blocks(c, on("feature")), true, c);
});

test("the hook blocks gh api calls to merge endpoints", () => {
	for (const c of [
		"gh api -X PUT repos/o/r/pulls/12/merge",
		"gh api --method PUT /repos/o/r/pulls/12/merge -f merge_method=squash",
		'gh api "repos/o/r/pulls/12/merge"',
		"gh api -X POST repos/o/r/merges -f base=main -f head=feature",
		"gh api repos/o/r/merges/",
		`gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`,
		`gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {pullRequestId: "x"}) { clientMutationId } }'`,
		"curl -X PUT -H 'Authorization: token x' https://api.github.com/repos/o/r/pulls/12/merge",
	])
		assert.equal(blocks(c, on("feature")), true, c);
});

test("the hook blocks git push to the default branch", () => {
	for (const [c, branch] of [
		["git push origin main", "feature"],
		["git push origin HEAD:main", "feature"],
		["git push origin feature:main", "feature"],
		["git push origin +HEAD:refs/heads/main", "feature"],
		["git push -f origin main", "feature"],
		["git push --force-with-lease origin feature main", "feature"],
		["git push", "main"],
		["git push origin", "main"],
		["git push -u origin HEAD", "main"],
		["git -C repo push origin main", "feature"],
		["git push --all origin", "feature"],
		["git push --mirror", "feature"],
		["git push origin :main", "feature"],
	] as const)
		assert.equal(blocks(c, on(branch)), true, `${c} on ${branch}`);
});

test("the hook allows everything else", () => {
	for (const [c, branch] of [
		["git push origin feature", "feature"],
		["git push -u origin HEAD", "feature"],
		["git push", "feature"],
		["git push origin main:feature", "main"],
		["git push origin HEAD:feature", "main"],
		["git push origin v1.0", "feature"],
		["git push -o merge_request.create origin feature", "feature"],
		["git push origin maintenance", "feature"],
		["git merge main", "feature"],
		["git pull origin main", "feature"],
		["gh pr create --draft --title 'merge main'", "feature"],
		["gh pr view 12 --json mergeable", "feature"],
		["gh pr ready 12", "feature"],
		["gh pr checks 12 --watch", "feature"],
		["gh api repos/o/r/pulls/12", "feature"],
		["gh api repos/o/r/pulls/12/merge-base", "feature"],
		["gh api graphql -f query='{viewer{login}}'", "feature"],
		["echo 'gh pr merge 12'", "feature"],
		["grep -rn 'git push origin main' .", "feature"],
		["pnpm test", "feature"],
	] as const)
		assert.equal(blocks(c, on(branch)), false, `${c} on ${branch}`);
	// A bare push with no known branch (detached HEAD) is let through; it fails on its own.
	assert.equal(blocks("git push", on(null)), false);
});

const hook = (input: unknown, cwd: string, env: Record<string, string> = {}) =>
	spawnSync(process.execPath, [join(import.meta.dirname, "hooks/block-merge.ts")], {
		input: JSON.stringify(input),
		encoding: "utf8",
		cwd,
		env: { ...process.env, ...env },
	});

test("the hook process exits 2 with the reason to block, and 0 to allow", () => {
	const dir = mkdtempSync(join(tmpdir(), "hook-"));
	const bash = (command: string) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: dir, tool_input: { command } });
	const blocked = hook(bash("gh pr merge 3 --squash"), dir, { FEANOR_DEFAULT_BRANCH: "main" });
	assert.equal(blocked.status, 2);
	assert.equal(blocked.stderr.trim(), BLOCKED);
	assert.match(blocked.stderr, /Merging is the requester's job/);
	assert.equal(hook(bash("git push origin trunk"), dir, { FEANOR_DEFAULT_BRANCH: "trunk" }).status, 2);
	assert.equal(hook(bash("git push origin main"), dir, { FEANOR_DEFAULT_BRANCH: "trunk" }).status, 0);
	assert.equal(hook(bash("gh pr create --draft"), dir).status, 0);
	assert.equal(hook({ tool_name: "Read", tool_input: { file_path: "x" } }, dir).status, 0);
});

test("the hook process reads the current branch for a bare push", () => {
	const dir = mkdtempSync(join(tmpdir(), "hook-git-"));
	const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
	git("init", "-q", "-b", "main");
	git("commit", "-q", "--allow-empty", "-m", "x");
	const bash = { tool_name: "Bash", cwd: dir, tool_input: { command: "git push" } };
	const env = { FEANOR_DEFAULT_BRANCH: "main" };
	assert.equal(hook(bash, dir, env).status, 2);
	git("checkout", "-q", "-b", "feature");
	assert.equal(hook(bash, dir, env).status, 0);
});

test("isApproval ignores capitals, punctuation and spaces, and nothing else", () => {
	for (const t of ["approved", "Approved", "APPROVED!", " approved. ", "**Approved**", "Approved 👍"]) assert.equal(isApproval(t), true, t);
	for (const t of ["approve", "not approved", "approved, but rename the file", "looks good", "lgtm", "yes", ""]) assert.equal(isApproval(t), false, t);
});

test("replyText drops the sender of each kind of reply", () => {
	assert.equal(replyText({ text: "@jim: Approved." }), "Approved.");
	assert.equal(replyText({ text: "James Hopgood (in console): approved" }), "approved");
	assert.equal(replyText({ text: "James Hopgood (in Linear): approved" }), "approved");
	assert.equal(replyText({ text: "@jim (review on https://x, approved)\n\nPull request #1" }).startsWith("@jim (review"), true);
});

const thread = (...entries: [string, string][]) => ({ thread: entries.map(([from, text]) => ({ from, text })) });

test("approvalGiven: only an approval after the stage last waited passes", () => {
	// The console's Approve button, and an "approved" reply in Linear or on GitHub.
	assert.equal(approvalGiven(thread(["factory/spec", "Approve?"], ["requester", "J (in console): approved"]), "spec"), true);
	assert.equal(approvalGiven(thread(["factory/spec", "Approve?"], ["requester", "J (in Linear): Approved!"]), "spec"), true);
	assert.equal(approvalGiven(thread(["factory/spec", "Approve?"], ["requester", "@j: approved"]), "spec"), true);
	// Feedback refuses, and the newest reply wins.
	assert.equal(approvalGiven(thread(["factory/spec", "Approve?"], ["requester", "@j: looks good, ship it"]), "spec"), false);
	assert.equal(approvalGiven(thread(["factory/spec", "Approve?"], ["requester", "@j: approved"], ["requester", "@j: wait, one more thing"]), "spec"), false);
	// An approval before the stage last waited doesn't count.
	assert.equal(approvalGiven(thread(["factory/spec", "v1?"], ["requester", "@j: approved"], ["factory/spec", "v2?"]), "spec"), false);
	// Nor one given to another stage, or with the stage never having waited.
	assert.equal(approvalGiven(thread(["factory/triage", "Which?"], ["requester", "@j: approved"]), "spec"), false);
	assert.equal(approvalGiven({}, "spec"), false);
});

test("approvalMessage asks for approval and keeps the stage's own message", () => {
	const m = approvalMessage("spec", "implement", "The spec is ready.");
	assert.match(m, /`spec` wants to go on to `implement`, which needs your approval/);
	assert.match(m, /Reply "approved"/);
	assert.match(m, /The spec is ready\./);
});

const pull = (number: number, login: string, sha: string, type = "Bot"): MergedPull => ({
	number,
	html_url: `https://github.com/o/r/pull/${number}`,
	merged_at: "2026-12-11T10:05:00Z",
	merge_commit_sha: sha,
	merged_by: { login, type },
});

test("detectMerge finds a moved head and the bot's merges, and nothing otherwise", () => {
	assert.equal(detectMerge("a", "a", [], "feanor[bot]"), null);
	// A direct push to the default branch.
	assert.deepEqual(detectMerge("a", "b", [], "feanor[bot]"), { commit: "b", pulls: [] });
	// The bot merged a pull request: both the head and the pull request are reported.
	const mine = pull(7, "feanor[bot]", "b");
	assert.deepEqual(detectMerge("a", "b", [mine], "feanor[bot]"), { commit: "b", pulls: [mine] });
	// Someone else merged during the run, and that merge is the new head: not the factory's.
	assert.equal(detectMerge("a", "c", [pull(8, "jim", "c", "User")], "feanor[bot]"), null);
	// …but a further move past it is.
	assert.deepEqual(detectMerge("a", "d", [pull(8, "jim", "c", "User")], "feanor[bot]"), { commit: "d", pulls: [] });
	// With the bot unknown, any Bot account's merge counts.
	assert.deepEqual(detectMerge("a", "a", [pull(9, "other[bot]", "z")], null)?.pulls.map((p) => p.number), [9]);
	assert.equal(detectMerge("a", "a", [pull(9, "jim", "z", "User")], null), null);
});

test("mergeMessage names the commit and pull requests, and says nothing was reverted", () => {
	const m = mergeMessage({ commit: "abc123", pulls: [pull(7, "feanor[bot]", "abc123")] }, "main", "o/r");
	assert.match(m, /never merges/);
	assert.match(m, /`main` moved to https:\/\/github\.com\/o\/r\/commit\/abc123/);
	assert.match(m, /https:\/\/github\.com\/o\/r\/pull\/7 was merged by `feanor\[bot\]`/);
	assert.match(m, /Nothing was reverted/);
});

test("checkMerge reads the head, then the pull requests merged since the baseline", () => {
	let head = "a";
	const calls: string[] = [];
	const ghFn = (args: string[]) => {
		const key = args.join(" ");
		calls.push(key);
		if (key.startsWith("api graphql")) return JSON.stringify({ data: { viewer: { login: "feanor[bot]" } } });
		if (key === "api repos/o/r/branches/main") return JSON.stringify({ commit: { sha: head } });
		if (key.startsWith("api repos/o/r/pulls?state=closed"))
			return JSON.stringify([
				{ number: 7, merged_at: "2026-12-11T10:05:00Z" },
				{ number: 6, merged_at: null },
				{ number: 5, merged_at: "2026-12-11T09:00:00Z" },
			]);
		if (key === "api repos/o/r/pulls/7") return JSON.stringify(pull(7, "feanor[bot]", "b"));
		throw new Error(`unexpected gh ${key}`);
	};
	const base = mergeBaseline(ghFn, "o/r", "main", new Date("2026-12-11T10:00:00.500Z"));
	assert.deepEqual(base, { branch: "main", head: "a", bot: "feanor[bot]", since: "2026-12-11T10:00:00.500Z" });
	head = "b";
	const found = checkMerge(ghFn, "o/r", base);
	assert.equal(found?.commit, "b");
	assert.deepEqual(found?.pulls.map((p) => p.number), [7]);
	// Only the pull request merged in the window is read on its own.
	assert.ok(!calls.includes("api repos/o/r/pulls/5"));
	// The bot unknown (viewer unreadable) is null, not a failure.
	const noViewer = (args: string[]) => (args[1] === "graphql" ? "{}" : ghFn(args));
	assert.equal(mergeBaseline(noViewer, "o/r", "main").bot, null);
});

// ---------- repository rules ----------

test("globs match whole paths: * and ? within a segment, ** across, {a,b} either, dots included", () => {
	const yes: [string, string][] = [
		["README.md", "*.md"],
		["docs/a.md", "docs/*.md"],
		["docs/a/b/c.md", "docs/**"],
		["docs/a/b/c.md", "docs/**/*.md"],
		["docs/c.md", "docs/**/*.md"],
		["a/b/c.ts", "**/*.ts"],
		["c.ts", "**/*.ts"],
		[".github/workflows/ci.yml", "**/*.yml"],
		[".github/workflows/ci.yml", ".github/"],
		["src/x.test.ts", "src/*.{test,spec}.ts"],
		["src/x.spec.ts", "/src/*.{test,spec}.ts"],
		["a1.txt", "a?.txt"],
		["a+b(1).txt", "a+b(1).txt"],
	];
	for (const [path, glob] of yes) assert.equal(globRegExp(glob).test(path), true, `${glob} ~ ${path}`);
	const no: [string, string][] = [
		["docs/a.md", "*.md"],
		["docs/a/b.md", "docs/*.md"],
		["docsx/a.md", "docs/**"],
		["src/x.ts", "src/*.{test,spec}.ts"],
		["a12.txt", "a?.txt"],
		["a/1.txt", "a?1.txt"],
		["abc", "a.c"],
	];
	for (const [path, glob] of no) assert.equal(globRegExp(glob).test(path), false, `${glob} !~ ${path}`);
	// An unclosed brace is literal rather than an error.
	assert.equal(matchesAny("a{b", ["a{b"]), true);
});

test("checkRules: a change matching `changed` needs a file matching `require`", () => {
	const rules = [
		{ name: "migrations-need-tests", changed: [".factory/relay/migrations/**"], require: [".factory/relay/src/*.test.ts"] },
		{ name: "no-lockfile", changed: ["**/pnpm-lock.yaml"], require: [] },
		{ name: "runner-docs", changed: [".factory/runner/**/*.ts"], require: ["README.md", "specs/**"] },
	];
	assert.deepEqual(checkRules(rules, ["README.md"]), []);
	assert.deepEqual(checkRules(rules, [".factory/relay/migrations/0005_x.sql", ".factory/relay/src/runner.test.ts"]), []);
	assert.deepEqual(checkRules(rules, [".factory/relay/migrations/0005_x.sql", ".factory/relay/migrations/0006_y.sql", "README.md"]), [
		{ rule: "migrations-need-tests", files: [".factory/relay/migrations/0005_x.sql", ".factory/relay/migrations/0006_y.sql"], require: [".factory/relay/src/*.test.ts"] },
	]);
	assert.deepEqual(
		checkRules(rules, ["console/pnpm-lock.yaml", ".factory/runner/types/a.ts"]).map((f) => [f.rule, f.files]),
		[
			["no-lockfile", ["console/pnpm-lock.yaml"]],
			["runner-docs", [".factory/runner/types/a.ts"]],
		],
	);
	assert.deepEqual(checkRules(rules, [".factory/runner/gates.ts", "specs/blueprint-harness.md"]), []);
	assert.deepEqual(checkRules([], ["anything"]), []);
});

test("ruleMessage names each rule and the files that broke it", () => {
	const m = ruleMessage(
		[
			{ rule: "migrations-need-tests", files: ["m/1.sql"], require: ["**/*.test.ts"] },
			{ rule: "no-lockfile", files: Array.from({ length: 25 }, (_, i) => `f${i}`), require: [] },
		],
		"implement",
		"https://github.com/o/r/pull/5",
		"Opened the PR.",
	);
	assert.match(m, /pull\/5 breaks the repository's rules/);
	assert.match(m, /\*\*`migrations-need-tests`\*\*: `m\/1.sql` changed, and no changed file matches `\*\*\/\*.test.ts`/);
	assert.match(m, /`no-lockfile`.*`f19` and 5 more changed, which this rule doesn't allow/);
	assert.match(m, /Reply to run `implement` again/);
	assert.match(m, /The stage said:\n\nOpened the PR\.$/);
});

// ---------- budget ----------

test("parseBudgetRaise accepts any capitals, an optional $ and decimals", () => {
	assert.equal(parseBudgetRaise("raise the budget to $12"), 12);
	assert.equal(parseBudgetRaise("Raise The Budget To 12.50"), 12.5);
	assert.equal(parseBudgetRaise("  RAISE THE BUDGET TO $ 7.25. "), 7.25);
	assert.equal(parseBudgetRaise("raise the budget to $.5"), 0.5);
	for (const t of ["raise the budget to $0", "raise the budget", "raise the budget to $ten", "please raise the budget to $5", "raise the budget to $5 and keep going", "raise the budget to -5", "lower the budget to $5", "raise the budget to $1e3"])
		assert.equal(parseBudgetRaise(t), null, t);
});

test("overBudget: cost so far plus the estimate over the budget, or nothing left; never with no budget", () => {
	assert.equal(overBudget(4, 2, 5), true);
	assert.equal(overBudget(4, 1, 5), false);
	assert.equal(overBudget(5, 0, 5), true);
	assert.equal(overBudget(0, 0, 5), false);
	assert.equal(overBudget(100, 100, null), false);
});

test("raiseTo is the next whole dollar above the cost plus twice the estimate", () => {
	assert.equal(raiseTo(4.2, 1.3), 7);
	assert.equal(raiseTo(5, 0), 6);
	assert.equal(raiseTo(4, 0.5), 6);
});

test("budgetLeft is what's left, in cents and at least one, or null with no budget", () => {
	assert.equal(budgetLeft(3.333, 10), 6.66);
	assert.equal(budgetLeft(9.999, 10), 0.01);
	assert.equal(budgetLeft(2, 4.3), 2.3);
	assert.equal(budgetLeft(1, null), null);
});

test("the budget message gives spend, budget and estimate, with Raise and Stop", () => {
	const check = { spent: 4.2, estimate: 1.3, budget: 5 };
	const m = budgetMessage("implement", check);
	assert.match(m, /Spent so far: \$4\.20 of \$5\.00/);
	assert.match(m, /estimate for `implement` is its highest cost so far in this task, \$1\.30/);
	assert.match(m, /"raise the budget to \$7"/);
	assert.match(budgetMessage("triage", { spent: 5, estimate: 0, budget: 5 }), /is \$0, as it hasn't run/);
	assert.match(budgetMessage("implement", check, 3), /^\$3 isn't above the \$4\.20 spent/);
	assert.deepEqual(budgetOptions(check), [
		{ label: "Raise the budget to $7", reply: "raise the budget to $7" },
		{ label: "Stop", reply: "stop" },
	]);
	assert.equal(isStop("Stop."), true);
	assert.equal(isStop("stop the presses"), false);
});

test("replyTo is the newest requester reply after the stage last posted, without its sender", () => {
	const thread = [
		{ from: "factory/implement", text: "Over budget." },
		{ from: "requester", text: "@j: hmm" },
		{ from: "requester", text: "Jo (in Linear): raise the budget to $9" },
	];
	assert.equal(replyTo({ thread }, "implement"), "raise the budget to $9");
	assert.equal(replyTo({ thread }, "handoff"), null);
	assert.equal(replyTo({ thread: [...thread, { from: "factory/implement", text: "Done." }] }, "implement"), null);
});
