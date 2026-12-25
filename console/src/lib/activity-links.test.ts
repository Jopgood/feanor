import assert from "node:assert/strict";
import { test } from "node:test";
import { apiRepo, integrationName, rowLinks, rowTask, rowTrace, taskLabel } from "./activity-links.ts";

const links = { task: { label: "JOP-126", url: null }, issue: "https://github.com/Owner/App/issues/7", run: "https://github.com/Owner/App/actions/runs/9", trace: null };

test("the Task cell: the short repository, or just the issue in one repository's view, and the integration's ID", () => {
	const row = { repo: "owner/app", issue: 7, external_ref: "JOP-126", links };
	assert.deepEqual(taskLabel(row, false), { issue: "app#7", ref: "JOP-126" });
	assert.deepEqual(taskLabel(row, true), { issue: "#7", ref: "JOP-126" });
	assert.deepEqual(taskLabel({ repo: null, issue: null, external_ref: null, links: undefined }, false), { issue: null, ref: null });
	// GitHub's own task label is the issue itself, so it isn't shown twice.
	assert.deepEqual(taskLabel({ repo: "owner/app", issue: 7, external_ref: null, links: { ...links, task: { label: "owner/app#7", url: null } } }, false), { issue: "app#7", ref: null });
});

test("a row's repository is spelled as the API spells it, and only when the session sees it", () => {
	assert.equal(apiRepo("owner/app", ["Owner/App", "Owner/Other"]), "Owner/App");
	assert.equal(apiRepo("owner/hidden", ["Owner/App"]), null);
	assert.equal(apiRepo(null, ["Owner/App"]), null);
});

test("the links: run, tracking issue, pull request, and the integration's task", () => {
	const items = rowLinks({ issue: 7, run_id: "9", integration: "linear", links }, "Owner/App", { number: 12, title: "Add it", url: "https://github.com/Owner/App/pull/12" });
	assert.deepEqual(
		items.map((i) => [i.label, i.value, i.href]),
		[
			["Actions run", "9", links.run],
			["Tracking issue", "Owner/App#7", links.issue],
			["Pull request", "#12 Add it", "https://github.com/Owner/App/pull/12"],
			["Task in Linear", "JOP-126", null],
		],
	);
});

test("Open task: the row's repository as the API spells it, and its issue; none without a task the session sees", () => {
	assert.deepEqual(rowTask({ repo: "owner/app", issue: 7 }, ["Owner/App"]), { repo: "Owner/App", issue: 7 });
	assert.equal(rowTask({ repo: "owner/app", issue: null }, ["Owner/App"]), null);
	assert.equal(rowTask({ repo: null, issue: null }, ["Owner/App"]), null);
	assert.equal(rowTask({ repo: "owner/hidden", issue: 7 }, ["Owner/App"]), null);
});

test("GitHub's task is its tracking issue, listed once; a row with no task has no links", () => {
	const github = { ...links, task: { label: "Owner/App#7", url: links.issue } };
	assert.deepEqual(
		rowLinks({ issue: 7, run_id: null, integration: "github", links: github }, "Owner/App", null).map((i) => i.label),
		["Actions run", "Tracking issue"],
	);
	assert.deepEqual(rowLinks({ issue: null, run_id: null, integration: null, links: undefined }, null, null), []);
	assert.equal(integrationName(null), "its integration");
});

test("Open trace: a finished stage's trace in its repository; none without a trace, or in a repository the session doesn't see", () => {
	const row = { repo: "owner/app", issue: 7, links: { ...links, trace: "t1" } };
	assert.deepEqual(rowTrace(row, ["Owner/App"]), { repo: "Owner/App", trace: "t1" });
	assert.equal(rowTrace(row, ["Owner/Other"]), null);
	assert.equal(rowTrace({ ...row, links }, ["Owner/App"]), null);
	assert.equal(rowTrace({ repo: "owner/app" }, ["Owner/App"]), null);
});
