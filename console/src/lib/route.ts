// The console's address (specs/console-state.md, Routing): `/all` is the all-repositories view and
// `/all/activity` their activity, `/r/owner/name/view` one repository's view, and
// `/r/owner/name/tasks/9` a task in it. `/add` is Add a project, and `/add/owner/name` that flow for
// one repository. `all`, `add` and `r` are top-level, so none of them is read as an owner. The bare
// `/` opens `/all`. The activity view keeps its filters in the query (`/all/activity?level=error`,
// written by nuqs); other views drop it. Old `#/…` addresses are rewritten to paths once at
// startup (`fromHash`). Pure functions, so the router is tested without a browser.

export const VIEWS = ["tasks", "activity", "blueprint", "automations", "runs"] as const;
export type View = (typeof VIEWS)[number];

/** The views of all repositories: their tasks (`/all`) and their activity. */
export const ALL_VIEWS = ["tasks", "activity"] as const;
export type AllView = (typeof ALL_VIEWS)[number];

export type Route =
	/** `query` is the activity view's filters, the part after `?` without it; "" elsewhere. */
	| { kind: "all"; view: AllView; query: string }
	| { kind: "repo"; repo: string; view: View; issue: number | null; query: string }
	/** Add a project: the repository list (`repo` null), or the steps for one repository. */
	| { kind: "add"; repo: string | null }
	/** An address that isn't either shape; the page shows "Not found or no access". */
	| { kind: "unknown" };

export const ALL: Route = { kind: "all", view: "tasks", query: "" };
export const ADD: Route = { kind: "add", repo: null };

const NAME = /^[A-Za-z0-9_.-]+$/;

/** The path's segments, decoded, or null when one doesn't decode. */
function segments(pathname: string): string[] | null {
	try {
		return pathname.split("/").filter(Boolean).map(decodeURIComponent);
	} catch {
		return null;
	}
}

/** `owner/name` from two segments, or null when either isn't a GitHub name. */
function repoOf(owner: string | undefined, name: string | undefined): string | null {
	return owner && name && NAME.test(owner) && NAME.test(name) ? `${owner}/${name}` : null;
}

/**
 * The route for a path and its query (`location.pathname`, `location.search`), or null for the
 * bare `/`, which goes to `/all`.
 */
export function parsePath(pathname: string, search = ""): Route | null {
	const parts = segments(pathname);
	if (!parts) return { kind: "unknown" };
	if (parts.length === 0) return null;
	const raw = search.replace(/^\?/, "");
	const [top, ...rest] = parts;
	if (top === "all") {
		if (rest.length === 0) return ALL;
		if (rest.length === 1 && rest[0] === "activity") return { kind: "all", view: "activity", query: raw };
		return { kind: "unknown" };
	}
	if (top === "add") {
		if (rest.length === 0) return ADD;
		const repo = repoOf(rest[0], rest[1]);
		return repo && rest.length === 2 ? { kind: "add", repo } : { kind: "unknown" };
	}
	if (top !== "r") return { kind: "unknown" };
	const [owner, name, view = "tasks", issue, ...extra] = rest;
	const repo = repoOf(owner, name);
	if (!repo || extra.length) return { kind: "unknown" };
	if (!(VIEWS as readonly string[]).includes(view)) return { kind: "unknown" };
	if (issue !== undefined && (view !== "tasks" || !/^[1-9]\d*$/.test(issue))) return { kind: "unknown" };
	const v = view as View; // one of VIEWS, checked above
	return { kind: "repo", repo, view: v, issue: issue ? Number(issue) : null, query: v === "activity" ? raw : "" };
}

const repoPath = (repo: string) => {
	const [owner, name] = repo.split("/");
	return `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
};

/** The path (and the activity view's query) for a route; `unknown` has none of its own, so it goes to `/all`. */
export function formatPath(route: Route): string {
	if (route.kind === "add") return route.repo ? `/add/${repoPath(route.repo)}` : "/add";
	const query = (view: View, q: string) => (view === "activity" && q ? `?${q}` : "");
	if (route.kind === "all") return route.view === "activity" ? `/all/activity${query("activity", route.query)}` : "/all";
	if (route.kind !== "repo") return "/all";
	const base = `/r/${repoPath(route.repo)}/${route.view}`;
	return route.view === "tasks" && route.issue ? `${base}/${route.issue}` : `${base}${query(route.view, route.query)}`;
}

/**
 * The path for an old hash address (behavior 8), or null when there is no hash to rewrite:
 * `#/all…` and `#/add…` keep their path, `#/owner/name/…` moves under `/r/`, and the query after
 * `?` is kept, so an old filtered activity link opens with its filters. A hash that isn't `#/…`
 * (an old `#tasks`), or that doesn't parse, goes to `/all`.
 */
export function fromHash(hash: string): string | null {
	const full = hash.replace(/^#/, "");
	if (full === "") return null;
	const mark = full.indexOf("?");
	const path = mark < 0 ? full : full.slice(0, mark);
	const query = mark < 0 ? "" : full.slice(mark);
	if (!path.startsWith("/")) return "/all";
	const parts = segments(path);
	if (!parts || parts.length === 0) return "/all";
	const moved = parts[0] === "all" || parts[0] === "add" ? path : `/r${path}`;
	const route = parsePath(moved, query);
	return route && route.kind !== "unknown" ? formatPath(route) : "/all";
}

/**
 * Where the switcher goes: "all", or a repository, keeping the current view (a task number
 * belongs to its repository, so it is dropped). The activity view keeps its filters, except
 * `repo`, which only all repositories has.
 */
export function switchTo(current: Route, target: "all" | string): string {
	const activity = (current.kind === "all" || current.kind === "repo") && current.view === "activity";
	const query = activity ? withoutParam(current.query, "repo") : "";
	if (target === "all") return formatPath(activity ? { kind: "all", view: "activity", query } : ALL);
	const view = current.kind === "repo" ? current.view : current.kind === "all" ? current.view : "tasks";
	return formatPath({ kind: "repo", repo: target, view, issue: null, query });
}

/** A query part without one parameter, the rest as written. */
function withoutParam(query: string, key: string): string {
	return query
		.split("&")
		.filter((p) => p !== "" && p.split("=")[0] !== key)
		.join("&");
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

/** What `handlesClick` reads from a click on a link. */
export interface LinkClick {
	button: number;
	metaKey: boolean;
	ctrlKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
	defaultPrevented: boolean;
	/** The link's `target` attribute, "" when it has none. */
	target: string;
	download: boolean;
	/** The link's resolved URL and the page's origin. */
	url: URL;
	origin: string;
}

/**
 * Whether the page handles a click on a link itself (behavior 5): a plain left click on a link to a
 * console page in this origin. Cmd, Ctrl, Shift, Alt or middle click, a `target` or `download`, and
 * links to the API, sign-in or another site are left to the browser.
 */
export function handlesClick(click: LinkClick): boolean {
	if (click.defaultPrevented || click.button !== 0) return false;
	if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
	if ((click.target && click.target !== "_self") || click.download) return false;
	if (click.url.origin !== click.origin) return false;
	const top = click.url.pathname.split("/")[1];
	return top === "all" || top === "add" || top === "r";
}
