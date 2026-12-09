import assert from "node:assert/strict";
import { test } from "node:test";
import { formatHash, pageFor, parseHash, projectApi, repoApi, switchTo, visibleRepo } from "./route.ts";

test("the router parses #/all and #/owner/name/view", () => {
	assert.deepEqual(parseHash("#/all"), { kind: "all" });
	assert.deepEqual(parseHash("#/Jopgood/feanor/blueprint"), { kind: "repo", repo: "Jopgood/feanor", view: "blueprint", issue: null });
	assert.deepEqual(parseHash("#/Jopgood/feanor/runs"), { kind: "repo", repo: "Jopgood/feanor", view: "runs", issue: null });
	assert.deepEqual(parseHash("#/Jopgood/feanor"), { kind: "repo", repo: "Jopgood/feanor", view: "tasks", issue: null });
	assert.deepEqual(parseHash("#/Jopgood/feanor/tasks/9"), { kind: "repo", repo: "Jopgood/feanor", view: "tasks", issue: 9 });
	assert.deepEqual(parseHash("#/acme/web.site-2/automations/"), { kind: "repo", repo: "acme/web.site-2", view: "automations", issue: null });
});

test("the bare address, and the old #view addresses, go to #/all", () => {
	for (const hash of ["", "#", "#/", "#tasks", "#blueprint"]) assert.equal(parseHash(hash), null, hash);
	assert.equal(formatHash({ kind: "unknown" }), "#/all");
});

test("addresses that aren't a repository view are unknown", () => {
	for (const hash of ["#/Jopgood", "#/Jopgood/feanor/settings", "#/Jopgood/feanor/runs/9", "#/Jopgood/feanor/tasks/x", "#/a b/c/tasks", "#/a/b/tasks/1/2", "#/%E0%A4%A/b"])
		assert.deepEqual(parseHash(hash), { kind: "unknown" }, hash);
});

test("#/add is Add a project, and #/add/o/n is its steps for one repository", () => {
	assert.deepEqual(parseHash("#/add"), { kind: "add", repo: null });
	assert.deepEqual(parseHash("#/add/"), { kind: "add", repo: null });
	assert.deepEqual(parseHash("#/add/o/n"), { kind: "add", repo: "o/n" });
	assert.deepEqual(parseHash("#/add/Jopgood/web.site-2"), { kind: "add", repo: "Jopgood/web.site-2" });
	// `add` is reserved: it is never read as an owner.
	for (const hash of ["#/add/o", "#/add/o/n/tasks", "#/add/a b/n", "#/add/o/%E0%A4%A"]) assert.deepEqual(parseHash(hash), { kind: "unknown" }, hash);
	assert.equal(formatHash({ kind: "add", repo: null }), "#/add");
	assert.equal(formatHash({ kind: "add", repo: "o/n" }), "#/add/o/n");
	// The flow checks access itself, so the page doesn't wait on the visible repositories.
	assert.equal(pageFor(parseHash("#/add/o/n")!, null), "add");
	assert.equal(pageFor(parseHash("#/add")!, []), "add");
	assert.equal(visibleRepo(parseHash("#/add/Jopgood/feanor")!, ["Jopgood/feanor"]), null);
	assert.equal(switchTo(parseHash("#/add/o/n")!, "Jopgood/marky"), "#/Jopgood/marky/tasks");
	assert.equal(projectApi("o/n"), "/api/projects/o/n");
	assert.equal(projectApi("o/n", "setup-pr", "merge"), "/api/projects/o/n/setup-pr/merge");
});

test("formatHash round-trips through parseHash", () => {
	for (const hash of ["#/all", "#/add", "#/add/o/n", "#/Jopgood/feanor/tasks", "#/Jopgood/feanor/tasks/12", "#/Jopgood/marky/automations"])
		assert.equal(formatHash(parseHash(hash)!), hash);
});

test("an unknown or inaccessible repository has no visible repository, so the page shows no access", () => {
	const repos = ["Jopgood/feanor", "Jopgood/marky"];
	assert.equal(visibleRepo(parseHash("#/jopgood/FEANOR/tasks")!, repos), "Jopgood/feanor");
	assert.equal(visibleRepo(parseHash("#/someone/private/tasks")!, repos), null);
	assert.equal(visibleRepo(parseHash("#/Jopgood/feanor/tasks")!, []), null);
	assert.equal(visibleRepo({ kind: "all" }, repos), null);

	assert.equal(pageFor(parseHash("#/someone/private/tasks")!, repos), "no-access");
	assert.equal(pageFor(parseHash("#/Jopgood/feanor/settings")!, repos), "no-access");
	assert.equal(pageFor(parseHash("#/Jopgood/feanor/tasks")!, repos), "repo");
	assert.equal(pageFor(parseHash("#/Jopgood/feanor/tasks")!, null), "loading");
	assert.equal(pageFor(parseHash("#/all")!, null), "all");
});

test("the switcher changes the address, keeping the view", () => {
	assert.equal(switchTo(parseHash("#/Jopgood/feanor/blueprint")!, "Jopgood/marky"), "#/Jopgood/marky/blueprint");
	assert.equal(switchTo(parseHash("#/Jopgood/feanor/tasks/9")!, "Jopgood/marky"), "#/Jopgood/marky/tasks");
	assert.equal(switchTo({ kind: "all" }, "Jopgood/marky"), "#/Jopgood/marky/tasks");
	assert.equal(switchTo(parseHash("#/Jopgood/feanor/runs")!, "all"), "#/all");
});

test("API paths come from the repository in the address", () => {
	assert.equal(repoApi("Jopgood/feanor", "tasks"), "/api/repos/Jopgood/feanor/tasks");
	assert.equal(repoApi("Jopgood/feanor", "tasks", 9, "pr"), "/api/repos/Jopgood/feanor/tasks/9/pr");
});
