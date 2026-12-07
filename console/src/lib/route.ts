// The console's address: `#/all` is the all-repositories view, `#/owner/name/view` one
// repository's view, and `#/owner/name/tasks/9` a task in it. `#/add` is Add a project, and
// `#/add/owner/name` that flow for one repository, so `add` can't be an owner here. The bare
// address opens `#/all`.
// Pure functions, so the router is tested without a browser.

export const VIEWS = ["tasks", "blueprint", "automations", "runs"] as const;
export type View = (typeof VIEWS)[number];

export type Route =
	| { kind: "all" }
	| { kind: "repo"; repo: string; view: View; issue: number | null }
	/** Add a project: the repository list (`repo` null), or the steps for one repository. */
	| { kind: "add"; repo: string | null }
	/** An address that isn't either shape; the page shows "Not found or no access". */
	| { kind: "unknown" };

export const ALL: Route = { kind: "all" };
export const ADD: Route = { kind: "add", repo: null };

const NAME = /^[A-Za-z0-9_.-]+$/;

/** The route for a `location.hash`, or null when it should go to `#/all` (the bare address). */
export function parseHash(hash: string): Route | null {
	const path = hash.replace(/^#/, "");
	if (path === "" || path === "/") return null;
	if (!path.startsWith("/")) return null; // an old `#tasks` address
	let parts: string[];
	try {
		parts = path.slice(1).split("/").filter(Boolean).map(decodeURIComponent);
	} catch {
		return { kind: "unknown" };
	}
	if (parts.length === 1 && parts[0] === "all") return ALL;
	if (parts[0] === "add") {
		if (parts.length === 1) return ADD;
		const [, owner, name, ...extra] = parts;
		if (!owner || !name || !NAME.test(owner) || !NAME.test(name) || extra.length) return { kind: "unknown" };
		return { kind: "add", repo: `${owner}/${name}` };
	}
	const [owner, name, view = "tasks", issue, ...rest] = parts;
	if (!owner || !name || !NAME.test(owner) || !NAME.test(name) || rest.length) return { kind: "unknown" };
	if (!(VIEWS as readonly string[]).includes(view)) return { kind: "unknown" };
	if (issue !== undefined && (view !== "tasks" || !/^[1-9]\d*$/.test(issue))) return { kind: "unknown" };
	return { kind: "repo", repo: `${owner}/${name}`, view: view as View, issue: issue ? Number(issue) : null };
}

/** The hash for a route; `unknown` has none of its own, so it goes to `#/all`. */
export function formatHash(route: Route): string {
	if (route.kind === "add") {
		if (!route.repo) return "#/add";
		const [owner, name] = route.repo.split("/");
		return `#/add/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
	}
	if (route.kind !== "repo") return "#/all";
	const [owner, name] = route.repo.split("/");
	const base = `#/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/${route.view}`;
	return route.view === "tasks" && route.issue ? `${base}/${route.issue}` : base;
}

/**
 * Where the switcher goes: "all", or a repository, keeping the current view (a task number
 * belongs to its repository, so it is dropped).
 */
export function switchTo(current: Route, target: "all" | string): string {
	if (target === "all") return formatHash(ALL);
	const view = current.kind === "repo" ? current.view : "tasks";
	return formatHash({ kind: "repo", repo: target, view, issue: null });
}

/**
 * The visible repository the route names, spelled as the API spells it, or null for "no access".
 * Owner and name match without case, as on GitHub.
 */
export function visibleRepo(route: Route, repos: readonly string[]): string | null {
	if (route.kind !== "repo") return null;
	const want = route.repo.toLowerCase();
	return repos.find((r) => r.toLowerCase() === want) ?? null;
}

/** The Add a project API path for a repository: `/api/projects/owner/name/...rest`. */
export function projectApi(repo: string, ...rest: string[]): string {
	const [owner, name] = repo.split("/");
	return ["/api/projects", encodeURIComponent(owner), encodeURIComponent(name), ...rest].join("/");
}

/** The API path for a repository: `/api/repos/owner/name/...rest`. */
export function repoApi(repo: string, ...rest: (string | number)[]): string {
	const [owner, name] = repo.split("/");
	return ["/api/repos", encodeURIComponent(owner), encodeURIComponent(name), ...rest.map(String)].join("/");
}

export type Page = "loading" | "all" | "add" | "repo" | "no-access";

/** What the page shows for a route, once the visible repositories (`repos`) are known. */
export function pageFor(route: Route, repos: readonly string[] | null): Page {
	if (route.kind === "all") return "all";
	if (route.kind === "add") return "add"; // the flow checks access itself, with /api/projects
	if (route.kind === "unknown") return "no-access";
	if (!repos) return "loading";
	return visibleRepo(route, repos) ? "repo" : "no-access";
}
