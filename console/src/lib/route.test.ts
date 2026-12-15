import assert from "node:assert/strict";
import { test } from "node:test";
import { ALL, formatPath, fromHash, handlesClick, type LinkClick, pageFor, parsePath, projectApi, repoApi, switchTo, visibleRepo } from "./route.ts";

/** The route for an address with its query, as `location` splits it. */
const at = (address: string) => {
	const i = address.indexOf("?");
	return i < 0 ? parsePath(address) : parsePath(address.slice(0, i), address.slice(i));
};
const route = (address: string) => {
	const r = at(address);
	assert.ok(r, address);
	return r;
};

test("the router parses /all and /r/owner/name/view", () => {
	assert.deepEqual(parsePath("/all"), ALL);
	assert.deepEqual(parsePath("/all/"), ALL);
	assert.deepEqual(parsePath("/r/Jopgood/feanor/blueprint"), { kind: "repo", repo: "Jopgood/feanor", view: "blueprint", issue: null, query: "" });
	assert.deepEqual(parsePath("/r/Jopgood/feanor/runs"), { kind: "repo", repo: "Jopgood/feanor", view: "runs", issue: null, query: "" });
	assert.deepEqual(parsePath("/r/Jopgood/feanor"), { kind: "repo", repo: "Jopgood/feanor", view: "tasks", issue: null, query: "" });
	assert.deepEqual(parsePath("/r/Jopgood/feanor/tasks/9"), { kind: "repo", repo: "Jopgood/feanor", view: "tasks", issue: 9, query: "" });
	assert.deepEqual(parsePath("/r/acme/web.site-2/automations/"), { kind: "repo", repo: "acme/web.site-2", view: "automations", issue: null, query: "" });
});

test("the bare / goes to /all, and an unknown route formats as /all", () => {
	for (const path of ["", "/", "//"]) assert.equal(parsePath(path), null, path);
	assert.equal(parsePath("/", "?level=error"), null);
	assert.equal(formatPath({ kind: "unknown" }), "/all");
});

test("paths the console doesn't recognise are unknown, and keep their address", () => {
	for (const path of [
		"/foo",
		"/r",
		"/r/owner",
		"/r/owner/name/nope",
		"/all/x",
		"/all/tasks",
		"/all/activity/9",
		"/Jopgood/feanor/tasks",
		"/r/Jopgood/feanor/settings",
		"/r/Jopgood/feanor/runs/9",
		"/r/Jopgood/feanor/tasks/x",
		"/r/Jopgood/feanor/tasks/0",
		"/r/a b/c/tasks",
		"/r/a/b/tasks/1/2",
		"/r/o/n/activity/9",
		"/r/%E0%A4%A/b",
		"/api/repos",
	])
		assert.deepEqual(parsePath(path), { kind: "unknown" }, path);
});

test("/add is Add a project, and /add/o/n is its steps for one repository", () => {
	assert.deepEqual(parsePath("/add"), { kind: "add", repo: null });
	assert.deepEqual(parsePath("/add/"), { kind: "add", repo: null });
	assert.deepEqual(parsePath("/add/o/n"), { kind: "add", repo: "o/n" });
	assert.deepEqual(parsePath("/add/Jopgood/web.site-2"), { kind: "add", repo: "Jopgood/web.site-2" });
	// `add`, `all` and `r` are top-level: never read as an owner.
	for (const path of ["/add/o", "/add/o/n/tasks", "/add/a b/n", "/add/o/%E0%A4%A"]) assert.deepEqual(parsePath(path), { kind: "unknown" }, path);
	assert.deepEqual(parsePath("/r/add/n"), { kind: "repo", repo: "add/n", view: "tasks", issue: null, query: "" });
	assert.equal(formatPath({ kind: "add", repo: null }), "/add");
	assert.equal(formatPath({ kind: "add", repo: "o/n" }), "/add/o/n");
	// The flow checks access itself, so the page doesn't wait on the visible repositories.
	assert.equal(pageFor(route("/add/o/n"), null), "add");
	assert.equal(pageFor(route("/add"), []), "add");
	assert.equal(visibleRepo(route("/add/Jopgood/feanor"), ["Jopgood/feanor"]), null);
	assert.equal(switchTo(route("/add/o/n"), "Jopgood/marky"), "/r/Jopgood/marky/tasks");
	assert.equal(projectApi("o/n"), "/api/projects/o/n");
	assert.equal(projectApi("o/n", "setup-pr", "merge"), "/api/projects/o/n/setup-pr/merge");
});

test("formatPath round-trips through parsePath for every address", () => {
	for (const address of [
		"/all",
		"/all/activity",
		"/all/activity?level=error,warn&repo=jopgood/feanor",
		"/add",
		"/add/o/n",
		"/r/Jopgood/feanor/tasks",
		"/r/Jopgood/feanor/tasks/12",
		"/r/Jopgood/feanor/activity",
		"/r/Jopgood/feanor/activity?issue=15&at=1700000000000-1700003600000",
		"/r/Jopgood/feanor/blueprint",
		"/r/Jopgood/marky/automations",
		"/r/Jopgood/marky/runs",
	])
		assert.equal(formatPath(route(address)), address);
	// `/r/owner/name` with no view opens tasks, and formats with it.
	assert.equal(formatPath(route("/r/o/n")), "/r/o/n/tasks");
});

test("an unknown or inaccessible repository has no visible repository, so the page shows no access", () => {
	const repos = ["Jopgood/feanor", "Jopgood/marky"];
	assert.equal(visibleRepo(route("/r/jopgood/FEANOR/tasks"), repos), "Jopgood/feanor");
	assert.equal(visibleRepo(route("/r/someone/private/tasks"), repos), null);
	assert.equal(visibleRepo(route("/r/Jopgood/feanor/tasks"), []), null);
	assert.equal(visibleRepo(ALL, repos), null);

	assert.equal(pageFor(route("/r/someone/private/tasks"), repos), "no-access");
	assert.equal(pageFor(route("/r/Jopgood/feanor/settings"), repos), "no-access");
	assert.equal(pageFor(route("/foo"), null), "no-access");
	assert.equal(pageFor(route("/r/Jopgood/feanor/tasks"), repos), "repo");
	assert.equal(pageFor(route("/r/Jopgood/feanor/tasks"), null), "loading");
	assert.equal(pageFor(route("/all"), null), "all");
});

test("the activity view, for one repository and for all of them, keeps its filters in the query", () => {
	assert.deepEqual(parsePath("/all/activity"), { kind: "all", view: "activity", query: "" });
	assert.deepEqual(parsePath("/all/activity", "?level=error&at=1-2"), { kind: "all", view: "activity", query: "level=error&at=1-2" });
	assert.deepEqual(parsePath("/r/Jopgood/feanor/activity", "?kind=run.started,run.finished"), {
		kind: "repo",
		repo: "Jopgood/feanor",
		view: "activity",
		issue: null,
		query: "kind=run.started,run.finished",
	});
	// Only the activity view keeps a query; elsewhere it is dropped, and the path still decides the route.
	assert.deepEqual(parsePath("/r/Jopgood/feanor/tasks", "?level=error"), { kind: "repo", repo: "Jopgood/feanor", view: "tasks", issue: null, query: "" });
	assert.deepEqual(parsePath("/all", "?level=error"), ALL);
	assert.equal(formatPath({ kind: "repo", repo: "o/n", view: "runs", issue: null, query: "level=error" }), "/r/o/n/runs");
	assert.equal(pageFor(route("/all/activity"), null), "all");
	assert.equal(pageFor(route("/r/Jopgood/feanor/activity"), ["Jopgood/feanor"]), "repo");
	assert.equal(visibleRepo(route("/r/jopgood/feanor/activity?level=error"), ["Jopgood/feanor"]), "Jopgood/feanor");
});

test("the switcher changes the address, keeping the view", () => {
	assert.equal(switchTo(route("/r/Jopgood/feanor/blueprint"), "Jopgood/marky"), "/r/Jopgood/marky/blueprint");
	assert.equal(switchTo(route("/r/Jopgood/feanor/tasks/9"), "Jopgood/marky"), "/r/Jopgood/marky/tasks");
	assert.equal(switchTo(ALL, "Jopgood/marky"), "/r/Jopgood/marky/tasks");
	assert.equal(switchTo(route("/r/Jopgood/feanor/runs"), "all"), "/all");
});

test("the switcher keeps the activity view and its filters, except the repository facet", () => {
	assert.equal(switchTo(route("/all/activity?level=error&repo=o/a"), "o/b"), "/r/o/b/activity?level=error");
	assert.equal(switchTo(route("/r/o/b/activity?level=error&issue=4"), "all"), "/all/activity?level=error&issue=4");
	assert.equal(switchTo(route("/r/o/b/activity"), "o/c"), "/r/o/c/activity");
	assert.equal(switchTo(route("/all/activity"), "all"), "/all/activity");
	// The other views of a repository have no all-repositories view, so they go to /all, without the query.
	assert.equal(switchTo(route("/r/o/b/blueprint"), "all"), "/all");
});

test("an old #/… address moves to its path, keeping its filters", () => {
	const cases: [string, string | null][] = [
		["", null],
		["#", null],
		["#/all", "/all"],
		["#/all/activity", "/all/activity"],
		["#/all/activity?level=error&at=1-2", "/all/activity?level=error&at=1-2"],
		["#/add", "/add"],
		["#/add/o/n", "/add/o/n"],
		["#/o/n", "/r/o/n/tasks"],
		["#/o/n/tasks/9", "/r/o/n/tasks/9"],
		["#/o/n/blueprint", "/r/o/n/blueprint"],
		["#/o/n/activity?level=error", "/r/o/n/activity?level=error"],
		["#/Jopgood/feanor/activity?kind=run.started,run.finished&issue=15", "/r/Jopgood/feanor/activity?kind=run.started,run.finished&issue=15"],
		// Only the activity view keeps a query.
		["#/o/n/tasks?level=error", "/r/o/n/tasks"],
		// Not `#/…`, or doesn't parse: /all.
		["#/", "/all"],
		["#tasks", "/all"],
		["#blueprint", "/all"],
		["#/o", "/all"],
		["#/o/n/settings", "/all"],
		["#/all/x", "/all"],
		["#/%E0%A4%A/b", "/all"],
	];
	for (const [hash, path] of cases) assert.equal(fromHash(hash), path, hash);
	// The path it gives parses to the same page.
	assert.deepEqual(route(fromHash("#/o/n/activity?level=error")!), { kind: "repo", repo: "o/n", view: "activity", issue: null, query: "level=error" });
});

test("the page handles plain left clicks on its own links, and leaves the rest to the browser", () => {
	const origin = "https://relay.example";
	const click = (over: Partial<LinkClick> = {}): LinkClick => ({
		button: 0,
		metaKey: false,
		ctrlKey: false,
		shiftKey: false,
		altKey: false,
		defaultPrevented: false,
		target: "",
		download: false,
		url: new URL("/r/o/n/runs", origin),
		origin,
		...over,
	});
	assert.equal(handlesClick(click()), true);
	for (const path of ["/all", "/all/activity?level=error", "/add", "/add/o/n", "/r/o/n/tasks/9"]) assert.equal(handlesClick(click({ url: new URL(path, origin) })), true, path);
	assert.equal(handlesClick(click({ target: "_self" })), true);
	// Open in a new tab, a new window, or a download.
	for (const over of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { target: "_blank" }, { download: true }, { defaultPrevented: true }])
		assert.equal(handlesClick(click(over)), false, JSON.stringify(over));
	// Another site, the API, sign-in and sign-out load as pages.
	for (const url of ["https://github.com/r/o/n", `${origin}/api/repos`, `${origin}/console/auth/signout`, `${origin}/manifest.webmanifest`])
		assert.equal(handlesClick(click({ url: new URL(url) })), false, url);
});

test("API paths come from the repository in the address", () => {
	assert.equal(repoApi("Jopgood/feanor", "tasks"), "/api/repos/Jopgood/feanor/tasks");
	assert.equal(repoApi("Jopgood/feanor", "tasks", 9, "pr"), "/api/repos/Jopgood/feanor/tasks/9/pr");
});
