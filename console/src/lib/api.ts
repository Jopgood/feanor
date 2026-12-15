import { projectApi, repoApi } from "./api-paths";
import type { PublicKey, SealedSecret } from "./seal";
import { signIn } from "./session";

export type Status = "waiting" | "running" | "failed" | "done";
export type StageStatus = Status | "pending";

export interface Task {
	issue: number;
	title: string;
	url: string;
	updatedAt: string;
	status: Status;
	error?: string;
	stage: string;
	source: "Linear" | "GitHub";
	requester: string | null;
	linearUrl: string | null;
	thread: { from: string; text: string; unposted?: boolean }[];
	question: string | null;
	outputs: Record<string, Record<string, unknown>>;
	runs: { url: string; stage: string | null }[];
	costUsd: number;
	progress: { stage: string; status: StageStatus }[];
}

/** One finished run of a stage, as the runner traced it (the relay's D1 `steps`). */
export interface TaskStep {
	issue: number;
	linear: string | null;
	stage: string;
	run_url: string;
	preset: string;
	worker: string;
	model: string;
	effort: string | null;
	budget_usd: number | null;
	cost_usd: number;
	started_at: string;
	duration_ms: number;
	/** The route taken, `wait`, `failed` or `gate:<name>`. */
	result: string;
	questions: number;
}

/** `GET /api/repos/:owner/:repo/tasks/:issue`: the task with its steps, oldest first. */
export type TaskDetail = Task & { steps: TaskStep[] };

export type CheckState = "passed" | "failed" | "pending" | "held";

/** A row of `GET /api/tasks?scope=all`: a task labelled with its repository. */
export type RepoTask = Task & { repo: string };

/** `GET /api/tasks?scope=all`. A repository that failed to load is in `errors`; the rest still come back. */
export interface AllTasks {
	tasks: RepoTask[];
	errors: { repo: string; message: string }[];
}

/** `GET /api/repos/:owner/:repo/tasks/:issue/pr`. `pr` is null when the task has no pull request. */
export type PullRequestView =
	| { pr: null }
	| {
			pr: {
				number: number;
				title: string;
				url: string;
				state: "draft" | "ready" | "merged" | "closed";
				head: string | null;
				fork: boolean;
				files: number;
				additions: number;
				deletions: number;
			};
			checks: { name: string; state: CheckState; url: string | null }[];
			held: number;
			threads: {
				open: number;
				latest: { author: string; body: string; path: string | null; line: number | null; url: string }[];
			};
			review: { id: number; reviewer: string; state: string; submittedAt: string; url: string } | null;
	  };

export interface RunRow {
	id: number;
	url: string;
	status: "queued" | "running" | "success" | "failed" | "cancelled" | "skipped";
	issue: number | null;
	event: string;
	stage: string | null;
	startedAt: string;
	durationSec: number;
}

export interface Blueprint {
	name: string;
	start: string;
	defaultWorker: string;
	stages: {
		name: string;
		worker: string;
		inputs: string;
		outputs: string;
		routes: { stage: string; when: string }[];
		instructions: string;
	}[];
	workers: { name: string; model: string | null; description: string; instructions: string }[];
}

export interface Automation {
	id: string;
	name: string;
	provider: string | null;
	event: string | null;
	enabled: boolean;
	description: string;
}

// ---------- Add a project (the relay's projects.ts) ----------

/** A repository in the Add a project list. */
export interface ProjectRepo {
	repo: string;
	installationId: number;
	admin: boolean;
	linked: boolean;
}

/** `GET /api/projects`: the user's installations and their repositories. */
export interface ProjectList {
	installations: { id: number; account: string | null; settingsUrl: string }[];
	repos: ProjectRepo[];
	/** The App's "install on more repositories" page, when the relay knows the App's slug. */
	installUrl: string | null;
}

/** A step that failed to load; the other steps still render. */
export type Step<T> = T | { error: string };

export const failed = <T,>(s: Step<T>): s is { error: string } => typeof s === "object" && s !== null && "error" in s;

/** What the installation lacks, as labels like "Issues (write)". */
export interface PermissionGaps {
	missing: string[];
	optional: string[];
	events: string[];
	secrets: { read: boolean; write: boolean };
	settingsUrl: string;
}

export interface SetupFile {
	path: string;
	exists: boolean;
	/** The default branch's version, shown read-only. */
	content: string | null;
	/** The template's version, beside an existing file. */
	template: string | null;
}

export interface SetupPullRequest {
	number: number;
	title: string;
	url: string;
	branch: string;
	mergeableState: string;
	files: { path: string; status: string; content: string | null }[];
	/** Why the merge is blocked; empty when it can merge. */
	blockers: string[];
}

export interface SetupState {
	done: boolean;
	defaultBranch: string;
	files: SetupFile[];
	pr: SetupPullRequest | null;
}

export interface SecretState {
	readable: boolean;
	writable: boolean;
	present: string[];
	done: boolean;
}

/** A Linear link: a team, or one project in it (`project` is "" for the whole team). */
export interface Link {
	team: string;
	project: string;
}

/** `GET /api/projects/:owner/:repo`: every step's state, from live data. */
export interface ProjectState {
	repo: string;
	installationId: number;
	permissions: Step<PermissionGaps>;
	linear: { org: string | null };
	links: Link[];
	otherOrgLinks: number;
	setup: Step<SetupState>;
	secret: Step<SecretState>;
}

/** `GET /api/linear/teams`: the console session's Linear workspace. */
export interface LinearTeams {
	org: string | null;
	installed: boolean;
	teams: { id: string; name: string; key: string; projects: { id: string; name: string }[] }[];
}

/** `offline`: the API didn't answer. `api`: it answered with an error (`status`, when it said one). */
export class ApiFailure extends Error {
	constructor(
		public kind: "offline" | "api",
		message: string,
		public status?: number,
		/** The error body's other fields, such as `linkedTo` on a link that would move. */
		public body?: Record<string, unknown>,
	) {
		super(message);
	}
}

export async function get<T>(path: string): Promise<T> {
	let r: Response;
	try {
		r = await fetch(path);
	} catch {
		throw new ApiFailure("offline", "Can't reach the console API.");
	}
	return read<T>(r);
}

export type TaskAction = "reply" | "approve" | "retry" | "stop";

export async function act(repo: string, issue: number, action: TaskAction, text?: string) {
	let r: Response;
	try {
		r = await fetch(repoApi(repo, "tasks", issue, action), {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text }),
		});
	} catch {
		throw new ApiFailure("offline", "Can't reach the console API.");
	}
	return read<{ ok: true }>(r);
}

/** Sends the pull request's latest review to the factory (a `github-review` dispatch). */
export async function sendReview(repo: string, issue: number) {
	let r: Response;
	try {
		r = await fetch(repoApi(repo, "tasks", issue, "review"), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
	} catch {
		throw new ApiFailure("offline", "Can't reach the console API.");
	}
	return read<{ ok: true; review: number }>(r);
}

/** A JSON request to the API; the answer is checked like a GET's. */
async function send<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
	let r: Response;
	try {
		r = await fetch(path, {
			method,
			headers: { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	} catch {
		throw new ApiFailure("offline", "Can't reach the console API.");
	}
	return read<T>(r);
}

/**
 * Links the repository to a Linear team or project. A team or project linked to another repository
 * comes back as `{ linkedTo }`, and is only moved when called again with `confirm`.
 */
export async function saveLink(repo: string, link: { team: string; project?: string; confirm?: boolean }) {
	try {
		return await send<{ links: Link[]; moved: string | null }>("PUT", projectApi(repo, "link"), link);
	} catch (e) {
		const linkedTo = e instanceof ApiFailure && e.status === 409 ? e.body?.linkedTo : undefined;
		if (typeof linkedTo === "string") return { linkedTo };
		throw e;
	}
}

/** Remove a project: deletes its links in the session's Linear workspace. */
export const removeLinks = (repo: string) => send<{ deleted: number; otherOrgLinks: number }>("DELETE", projectApi(repo, "link"));

export const openSetupPr = (repo: string) => send<{ pr: { url: string; number: number } | null }>("POST", projectApi(repo, "setup-pr"));

export const mergeSetupPr = (repo: string, number: number) =>
	send<{ merged: true; sha: string | null }>("POST", projectApi(repo, "setup-pr", "merge"), { number });

export const secretKey = (repo: string) => get<PublicKey>(projectApi(repo, "secret-key"));

/** Sends a secret sealed by `seal.ts`: the type allows only its three fields, none of them plain. */
export const putSecret = (repo: string, sealed: SealedSecret) =>
	send<{ ok: true; name: string }>("PUT", projectApi(repo, "secret"), {
		name: sealed.name,
		encrypted_value: sealed.encrypted_value,
		key_id: sealed.key_id,
	});

async function read<T>(r: Response): Promise<T> {
	if (r.status === 401) {
		signIn();
		throw new ApiFailure("api", "Signing in with GitHub…");
	}
	const body = await r.json().catch(() => null);
	if (!r.ok) throw new ApiFailure("api", body?.error ?? `The API answered ${r.status}.`, r.status, body ?? undefined);
	return body as T;
}
