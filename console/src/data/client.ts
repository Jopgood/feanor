// The console's one way to the relay's `/api` (specs/data-access-layer.md, behavior 8): the only
// `fetch`, every answer parsed with zod, and every failure an `ApiFailure`. The resource modules
// beside this file build on `get` and `send`; nothing outside `src/data/` makes a request.
import { z } from "zod";
import { signIn } from "@/lib/session";

/** How often a polled query refetches while the tab is shown (behavior 9). */
export const POLL_MS = 10_000;

/** `offline`: the API didn't answer. `api`: it answered with an error (`status`, when it said one), or an answer that didn't parse. */
export class ApiFailure extends Error {
	kind: "offline" | "api";
	status: number | undefined;
	/** The error body's other fields, such as `linkedTo` on a connection that would move. */
	body: Record<string, unknown> | undefined;

	constructor(kind: "offline" | "api", message: string, status?: number, body?: Record<string, unknown>) {
		super(message);
		this.name = "ApiFailure";
		this.kind = kind;
		this.status = status;
		this.body = body;
	}
}

/** A query's or mutation's error as an `ApiFailure`: the requests here only throw one, and anything else reads as an API error. */
export const failure = (error: unknown): ApiFailure | null =>
	error === null || error === undefined
		? null
		: error instanceof ApiFailure
			? error
			: new ApiFailure("api", error instanceof Error ? error.message : String(error));

/** The console's `fetch`, for the Activity table's transport, which reads the response itself. */
export const apiFetch: typeof fetch = (input, init) => fetch(input, init);

/** A GET of an API path, its answer parsed with `schema`. */
export async function get<S extends z.ZodType>(path: string, schema: S, signal?: AbortSignal): Promise<z.infer<S>> {
	return request(path, schema, { signal });
}

/** A GET of an API path whose answer is text, as it is. The browser undoes any `Content-Encoding` itself. */
export async function getText(path: string, signal?: AbortSignal): Promise<string> {
	const r = await answered(path, { signal });
	try {
		return await r.text();
	} catch (e) {
		if (signal?.aborted) throw e;
		throw new ApiFailure("offline", `The API's answer to ${path} stopped before its end.`);
	}
}

/** A JSON request to the API; the answer is checked like a GET's. */
export async function send<S extends z.ZodType>(method: "POST" | "PUT" | "DELETE", path: string, schema: S, body?: unknown): Promise<z.infer<S>> {
	return request(path, schema, {
		method,
		headers: { "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

/** A file sent as it is, its own bytes the request's body. */
export async function sendFile<S extends z.ZodType>(path: string, schema: S, file: Blob): Promise<z.infer<S>> {
	return request(path, schema, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
}

const ErrorBody = z.looseObject({ error: z.string().optional() });

/** A request's successful response. No answer, a 401 (which also signs in) and any other error are an `ApiFailure`. */
async function answered(path: string, init: RequestInit): Promise<Response> {
	let r: Response;
	try {
		r = await fetch(path, init);
	} catch {
		throw new ApiFailure("offline", "Can't reach the console API.");
	}
	if (r.status === 401) {
		signIn();
		throw new ApiFailure("api", "Signing in with GitHub…");
	}
	if (!r.ok) {
		const body: unknown = await r.json().catch(() => null);
		const e = ErrorBody.safeParse(body);
		throw new ApiFailure("api", (e.success ? e.data.error : undefined) ?? `The API answered ${r.status}.`, r.status, e.success ? e.data : undefined);
	}
	return r;
}

async function request<S extends z.ZodType>(path: string, schema: S, init: RequestInit): Promise<z.infer<S>> {
	const r = await answered(path, init);
	const body: unknown = await r.json().catch(() => null);
	const parsed = schema.safeParse(body);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		const where = issue && issue.path.length ? ` at ${issue.path.join(".")}` : "";
		throw new ApiFailure("api", `The API's answer to ${path} didn't parse${where}: ${issue?.message ?? "unknown shape"}.`, r.status);
	}
	return parsed.data;
}

/** The API path for a repository: `/api/repos/owner/name/...rest`. */
export function repoApi(repo: string, ...rest: (string | number)[]): string {
	const [owner = "", name = ""] = repo.split("/");
	return ["/api/repos", encodeURIComponent(owner), encodeURIComponent(name), ...rest.map(String)].join("/");
}

/** The Add a project API path for a repository: `/api/projects/owner/name/...rest`. */
export function projectApi(repo: string, ...rest: string[]): string {
	const [owner = "", name = ""] = repo.split("/");
	return ["/api/projects", encodeURIComponent(owner), encodeURIComponent(name), ...rest].join("/");
}

/**
 * The options a polled query adds (behavior 9): every 10 s while the tab is shown, and no retries,
 * as a failed poll shows at once and the next poll tries again. An answer is fresh for one poll, so
 * a view that mounts just after a route loader's prefetch doesn't ask again.
 */
export const POLLED = { refetchInterval: POLL_MS, refetchIntervalInBackground: false, staleTime: POLL_MS, retry: false } as const;

/** The options of a query read on each visit and by Check again, never on a timer or on focus. */
export const ONCE = { refetchOnWindowFocus: false, retry: false } as const;

/** The answer to an action that returns only `{ ok: true }`. */
export const Ok = z.looseObject({ ok: z.literal(true) });
