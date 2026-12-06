import { repoApi } from "./route";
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

/** `offline`: the API didn't answer. `api`: it answered with an error (`status`, when it said one). */
export class ApiFailure extends Error {
	constructor(
		public kind: "offline" | "api",
		message: string,
		public status?: number,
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

async function read<T>(r: Response): Promise<T> {
	if (r.status === 401) {
		signIn();
		throw new ApiFailure("api", "Signing in with GitHub…");
	}
	const body = await r.json().catch(() => null);
	if (!r.ok) throw new ApiFailure("api", body?.error ?? `The API answered ${r.status}.`, r.status);
	return body as T;
}
