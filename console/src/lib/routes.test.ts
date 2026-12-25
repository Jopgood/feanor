import assert from "node:assert/strict";
import { test } from "node:test";
import { findRepo, fromHash, githubNames, issueNumber, openTask, parseSearch, repoParams, stringifySearch, switchTarget, traceId } from "./routes.ts";

test("old #/ links move to their path, with /r in front of a repository and the query kept", () => {
	assert.equal(fromHash(""), null);
	assert.equal(fromHash("#"), null);
	assert.equal(fromHash("#/all"), "/all");
	assert.equal(fromHash("#/all/activity?level=error,warn"), "/all/activity?level=error,warn");
	assert.equal(fromHash("#/add"), "/add");
	assert.equal(fromHash("#/add/Jopgood/feanor"), "/add/Jopgood/feanor");
	assert.equal(fromHash("#/Jopgood/feanor/activity?level=error"), "/r/Jopgood/feanor/activity?level=error");
	assert.equal(fromHash("#/Jopgood/feanor/tasks/9"), "/r/Jopgood/feanor/tasks/9");
	// The router reads its hash without the `#`.
	assert.equal(fromHash("/Jopgood/feanor"), "/r/Jopgood/feanor");
	// A path that matches nothing is still moved; the router shows Not found for it.
	assert.equal(fromHash("#/Jopgood"), "/r/Jopgood");
	// An old `#tasks`, and a bare `#/`, go to /all.
	assert.equal(fromHash("#tasks"), "/all");
	assert.equal(fromHash("#/"), "/all");
	assert.equal(fromHash("#/?level=error"), "/all");
});

test("owner and name match only GitHub names", () => {
	assert.deepEqual(githubNames({ owner: "Jopgood", name: "feanor" }), { owner: "Jopgood", name: "feanor" });
	assert.deepEqual(githubNames({ owner: "acme", name: "web.site-2_x" }), { owner: "acme", name: "web.site-2_x" });
	for (const [owner, name] of [
		["a b", "c"],
		["o", "n?x"],
		["", "n"],
		["o", "é"],
	]) {
		assert.equal(githubNames({ owner, name }), false, `${owner}/${name}`);
	}
});

test("a task number is a positive whole number", () => {
	assert.deepEqual(issueNumber({ issue: "9" }), { issue: 9 });
	assert.deepEqual(issueNumber({ issue: "120" }), { issue: 120 });
	for (const issue of ["0", "x", "09", "-1", "1.5", ""]) assert.equal(issueNumber({ issue }), false, issue);
});

test("a trace is a UUID, in lower case", () => {
	const id = "0b0e7c8e-1f4e-4c4e-9d1a-2f1f3f5a6b7c";
	assert.deepEqual(traceId({ trace: id }), { trace: id });
	assert.deepEqual(traceId({ trace: id.toUpperCase() }), { trace: id });
	for (const trace of ["", "9", "transcript", `${id}0`, id.replaceAll("-", ""), `${id}/transcript`]) assert.equal(traceId({ trace }), false, trace);
});

test("the address's repository matches the list without case, in the API's spelling", () => {
	assert.equal(findRepo(["Jopgood/feanor"], "jopgood", "FEANOR"), "Jopgood/feanor");
	assert.equal(findRepo(["Jopgood/feanor"], "Jopgood", "other"), null);
	assert.deepEqual(repoParams("Jopgood/feanor"), { owner: "Jopgood", name: "feanor" });
});

const repo = { owner: "Owner", name: "App" };

test("the switcher keeps the view and drops the task number", () => {
	assert.deepEqual(switchTarget({ scope: "repo", view: "runs", search: {} }, "Owner/App"), { repo, view: "runs", search: undefined });
	// A task (`/tasks/9`) is the tasks view; the number isn't carried.
	assert.deepEqual(switchTarget({ scope: "repo", view: "tasks", search: {} }, "Owner/App"), { repo, view: "tasks", search: undefined });
	assert.deepEqual(switchTarget({ scope: "repo", view: "blueprint", search: {} }, "all"), { repo: null, view: "tasks", search: undefined });
	// A trace belongs to its repository too: another one opens on its tasks, without the open span.
	assert.deepEqual(switchTarget({ scope: "repo", view: null, search: { span: "3" } }, "Owner/App"), { repo, view: "tasks", search: undefined });
	assert.deepEqual(switchTarget({ scope: "all", view: "tasks", search: {} }, "Owner/App"), { repo, view: "tasks", search: undefined });
});

test("the switcher keeps the Activity filters except repo", () => {
	const search = { level: "error,warn", repo: "owner/other", issue: "7" };
	assert.deepEqual(switchTarget({ scope: "all", view: "activity", search }, "Owner/App"), { repo, view: "activity", search: { level: "error,warn", issue: "7" } });
	assert.deepEqual(switchTarget({ scope: "repo", view: "activity", search }, "all"), { repo: null, view: "activity", search: { level: "error,warn", issue: "7" } });
});

test("from Add a project or a not-found page, the switcher opens Tasks", () => {
	assert.deepEqual(switchTarget({ scope: "add", view: null, search: {} }, "Owner/App"), { repo, view: "tasks", search: undefined });
	assert.deepEqual(switchTarget({ scope: null, view: null, search: {} }, "Owner/App"), { repo, view: "tasks", search: undefined });
	assert.deepEqual(switchTarget({ scope: null, view: null, search: {} }, "all"), { repo: null, view: "tasks", search: undefined });
});

test("the query keeps plain strings, and comes back spelled as nuqs wrote it", () => {
	assert.deepEqual(parseSearch("?live=true&issue=7&level=error,warn"), { live: "true", issue: "7", level: "error,warn" });
	assert.deepEqual(parseSearch("a=1&a=2"), { a: ["1", "2"] });
	assert.deepEqual(parseSearch(""), {});
	for (const query of [
		"?level=error,warn&live=true",
		"?date=1765000000000-1765100000000&issue=7",
		"?step=a+b&repo=owner/app",
		'?q=%22quoted%22&pct=50%25&hash=%23x&amp=a%26b&plus=%2B',
		"?sort=date.desc&size=50",
	]) {
		assert.equal(stringifySearch(parseSearch(query)), query, query);
	}
	assert.equal(stringifySearch({}), "");
	assert.equal(stringifySearch({ a: undefined, b: "x" }), "?b=x");
});

test("the open task is the one the address names, never another in its place", () => {
	const tasks = [{ issue: 3 }, { issue: 4 }];
	assert.equal(openTask(tasks, [{ issue: 4 }], 3)?.issue, 3); // hidden by the list's filter, still open
	assert.equal(openTask(tasks, tasks, 25), null);
	assert.equal(openTask(tasks, [{ issue: 4 }], null)?.issue, 4);
	assert.equal(openTask([], [], null), null);
});
