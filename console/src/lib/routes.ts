// The logic the console's routes call (specs/console-router.md), kept out of `src/router.tsx` so
// Node tests reach it: the path-param checks, the old `#/…` rewrite, the repository switcher's
// target, and the query's parse and stringify. The router itself matches and builds addresses.
import type { ActivitySearch } from "./schemas/search";

/** One repository's views, in the order of their routes. */
export const VIEWS = ["tasks", "activity", "blueprint", "automations", "runs", "reviews", "integrations"] as const;
export type View = (typeof VIEWS)[number];

/** The views of all repositories: their tasks (`/all`) and their activity. */
export type AllView = "tasks" | "activity";

/** Where a route is, as its `staticData` says: all repositories, one repository, or Add a project. */
export type Scope = "all" | "repo" | "add";

/** A GitHub owner or repository name. */
const NAME = /^[A-Za-z0-9_.-]+$/;

/** `params.parse` for `$owner/$name`: no match (`false`) unless both are GitHub names. */
export function githubNames<P extends { owner: string; name: string }>(raw: P): { owner: string; name: string } | false {
	return NAME.test(raw.owner) && NAME.test(raw.name) ? { owner: raw.owner, name: raw.name } : false;
}

/** `params.parse` for `$issue`: a positive whole number, else no match. */
export function issueNumber(raw: { issue: string }): { issue: number } | false {
	return /^[1-9]\d*$/.test(raw.issue) ? { issue: Number(raw.issue) } : false;
}

/** `params.parse` for `$trace`: a trace's ID (a UUID, made by the runner), else no match. */
export function traceId(raw: { trace: string }): { trace: string } | false {
	return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw.trace) ? { trace: raw.trace.toLowerCase() } : false;
}

/** `owner/name` from the route's params. */
export const repoKey = (p: { owner: string; name: string }) => `${p.owner}/${p.name}`;

/** The route's params for `owner/name`. */
export function repoParams(repo: string): { owner: string; name: string } {
	const [owner = "", name = ""] = repo.split("/");
	return { owner, name };
}

/**
 * The open task: the one the address names, or null when the list doesn't have it, never another
 * task in its place. With no task in the address, the first one shown.
 */
export function openTask<T extends { issue: number }>(tasks: readonly T[], shown: readonly T[], selected: number | null): T | null {
	return (selected === null ? shown[0] : tasks.find((t) => t.issue === selected)) ?? null;
}

/** The repository the address names, spelled as the API spells it, or null for "no access". Owner and name match without case, as on GitHub. */
export function findRepo(repos: readonly string[], owner: string, name: string): string | null {
	const want = `${owner}/${name}`.toLowerCase();
	return repos.find((r) => r.toLowerCase() === want) ?? null;
}

/**
 * The path for an old hash address (behavior 6), or null when there is no hash: `#/all…` and
 * `#/add…` keep their path, `#/owner/name/…` moves under `/r/`, and the query after `?` is kept.
 * The router then matches the result like any address. A hash that isn't `#/…` (an old `#tasks`)
 * goes to `/all`, as the bare `/` does.
 */
export function fromHash(hash: string): string | null {
	const full = hash.replace(/^#/, "");
	if (full === "") return null;
	if (!full.startsWith("/")) return "/all";
	const mark = full.indexOf("?");
	const path = mark < 0 ? full : full.slice(0, mark);
	const query = mark < 0 ? "" : full.slice(mark);
	const top = path.split("/").find(Boolean);
	if (!top) return "/all";
	return (top === "all" || top === "add" ? path : `/r${path}`) + query;
}

/** Where the switcher is: the current route's scope and view, and its query. */
export interface SwitchFrom {
	/** null on a not-found page. */
	scope: Scope | null;
	view: View | null;
	search: Readonly<Record<string, unknown>>;
}

/** Where the switcher goes: all repositories' view, or a repository's, with the Activity filters to keep. */
export type SwitchTarget =
	| { repo: null; view: AllView; search: ActivitySearch | undefined }
	| { repo: { owner: string; name: string }; view: View; search: ActivitySearch | undefined };

/**
 * Where the switcher goes (behavior 5): "all", or a repository, keeping the current view (Tasks
 * from Add a project or a not-found page). A task number belongs to its repository, so it is
 * dropped. The Activity view keeps its filters, except `repo`, which only all repositories has.
 */
export function switchTarget(from: SwitchFrom, target: "all" | string): SwitchTarget {
	const activity = (from.scope === "all" || from.scope === "repo") && from.view === "activity";
	const search = activity ? withoutKey(from.search, "repo") : undefined;
	if (target === "all") return activity ? { repo: null, view: "activity", search } : { repo: null, view: "tasks", search: undefined };
	const view = (from.scope === "all" || from.scope === "repo") && from.view ? from.view : "tasks";
	return { repo: repoParams(target), view, search };
}

/** The query's string values without one key. */
function withoutKey(search: Readonly<Record<string, unknown>>, key: string): ActivitySearch {
	const out: ActivitySearch = {};
	for (const [k, v] of Object.entries(search)) {
		if (k === key) continue;
		if (typeof v === "string") out[k] = v;
		else if (Array.isArray(v) && v.every((x) => typeof x === "string")) out[k] = v;
	}
	return out;
}

/**
 * The router's `parseSearch`: each value as the plain string it is (a list when a key repeats),
 * with no JSON or number parsing, so nuqs reads exactly what it wrote.
 */
export function parseSearch(query: string): Record<string, string | string[]> {
	const out: Record<string, string | string[]> = {};
	for (const [key, value] of new URLSearchParams(query.replace(/^\?/, ""))) {
		const prev = out[key];
		out[key] = prev === undefined ? value : Array.isArray(prev) ? [...prev, value] : [prev, value];
	}
	return out;
}

/** Escapes a key as nuqs does. */
const encodeKey = (key: string) => key.replace(/#/g, "%23").replace(/&/g, "%26").replace(/\+/g, "%2B").replace(/=/g, "%3D").replace(/\?/g, "%3F");

/** Escapes a value as nuqs does (its `renderQueryString`), so commas, colons and the like stay readable. */
function encodeValue(value: string): string {
	return value
		.replace(/%/g, "%25")
		.replace(/\+/g, "%2B")
		.replace(/ /g, "+")
		.replace(/#/g, "%23")
		.replace(/&/g, "%26")
		.replace(/"/g, "%22")
		.replace(/'/g, "%27")
		.replace(/`/g, "%60")
		.replace(/</g, "%3C")
		.replace(/>/g, "%3E")
		.replace(/[\x00-\x1F]/g, (c) => encodeURIComponent(c));
}

/** One value as text: strings as they are, other values as JSON. */
const text = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));

/**
 * The router's `stringifySearch`: the query spelled as nuqs spells it, so the router never
 * rewrites a query nuqs wrote (behavior 7). Undefined values are left out.
 */
export function stringifySearch(search: Readonly<Record<string, unknown>>): string {
	const parts: string[] = [];
	for (const [key, value] of Object.entries(search)) {
		if (value === undefined) continue;
		for (const v of Array.isArray(value) ? value : [value]) parts.push(`${encodeKey(key)}=${encodeValue(text(v))}`);
	}
	return parts.length ? `?${parts.join("&")}` : "";
}
