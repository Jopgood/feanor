import assert from "node:assert/strict";
import { test } from "node:test";
import { changedFiles, checkPullRules, pullRefs } from "./rules.ts";
import type { Rule } from "./schemas/blueprint.ts";

test("pullRefs reads pull request URLs, #N and N, alone or in a list", () => {
	assert.deepEqual(pullRefs("https://github.com/o/r/pull/12", "x/y"), [{ repo: "o/r", number: 12, url: "https://github.com/o/r/pull/12" }]);
	assert.deepEqual(pullRefs("https://github.com/o/r/pull/12/files#diff", "x/y")[0]?.number, 12);
	assert.deepEqual(pullRefs("#7", "o/r"), [{ repo: "o/r", number: 7, url: "https://github.com/o/r/pull/7" }]);
	assert.deepEqual(pullRefs(7, "o/r").map((r) => r.number), [7]);
	assert.deepEqual(pullRefs(["https://github.com/o/r/pull/1", "#2", "none"], "o/r").map((r) => r.number), [1, 2]);
	for (const pr of ["", "none", "https://gitlab.com/o/r/pull/3", "https://github.com/o/r/issues/3", null, { url: "x" }]) assert.deepEqual(pullRefs(pr, "o/r"), [], String(pr));
	assert.deepEqual(pullRefs("#7", ""), []);
});

/** A fake `gh` that serves each pull request's files from `files`, and records its calls. */
const fakeGh = (files: Record<string, { filename: string; previous_filename?: string }[][]>, calls: string[][] = []) => (args: string[]) => {
	calls.push(args);
	const path = args.at(-1) ?? "";
	return JSON.stringify(files[path.replace(/\/files\?.*$/, "")] ?? [[]]);
};

test("changedFiles reads every page, and counts a renamed file under both names", () => {
	const calls: string[][] = [];
	const gh = fakeGh({ "repos/o/r/pulls/5": [[{ filename: "a.ts" }, { filename: "b/new.md", previous_filename: "b/old.md" }], [{ filename: "a.ts" }, { filename: "c.ts" }]] }, calls);
	assert.deepEqual(changedFiles(gh, { repo: "o/r", number: 5 }), ["a.ts", "b/new.md", "b/old.md", "c.ts"]);
	assert.deepEqual(calls[0], ["api", "--paginate", "--slurp", "repos/o/r/pulls/5/files?per_page=100"]);
	assert.throws(() => changedFiles(() => JSON.stringify([[{ name: "x" }]]), { repo: "o/r", number: 5 }), /GitHub files of o\/r#5/);
});

test("checkPullRules returns the first pull request that breaks a rule, with what it broke", () => {
	const rules: Rule[] = [{ name: "sql-needs-test", changed: ["**/*.sql"], require: ["**/*.test.ts"] }];
	const gh = fakeGh({
		"repos/o/r/pulls/1": [[{ filename: "README.md" }]],
		"repos/o/r/pulls/2": [[{ filename: "migrations/0005.sql" }]],
		"repos/o/r/pulls/3": [[{ filename: "migrations/0005.sql" }, { filename: "src/db.test.ts" }]],
	});
	assert.equal(checkPullRules(gh, rules, "#1", "o/r"), null);
	assert.equal(checkPullRules(gh, rules, "https://github.com/o/r/pull/3", "o/r"), null);
	assert.deepEqual(checkPullRules(gh, rules, ["#1", "#2"], "o/r"), {
		pr: "https://github.com/o/r/pull/2",
		failures: [{ rule: "sql-needs-test", files: ["migrations/0005.sql"], require: ["**/*.test.ts"] }],
	});
	// No rules, or no pull request named: nothing is read.
	const calls: string[][] = [];
	assert.equal(checkPullRules(fakeGh({}, calls), [], "#2", "o/r"), null);
	assert.equal(checkPullRules(fakeGh({}, calls), rules, "none", "o/r"), null);
	assert.equal(calls.length, 0);
});
