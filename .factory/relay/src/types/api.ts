// What the console API (api.ts) builds and sends back. The console reads these.
import type { StageOutputs, ThreadEntry } from "../../../runner/schemas/state.ts";
import type { StepRecord } from "../../../runner/schemas/step.ts";
import type { RowLink } from "./integration.ts";
import type { StepTrace, TraceSummary } from "./traces.ts";

export type TaskStatus = "done" | "running" | "failed" | "waiting";

export interface StageSegment {
	stage: string;
	status: "done" | "pending" | "failed" | "running" | "waiting";
}

/** A task's origin, with the label and link its integration's `describe` gives. */
export interface TaskOriginView {
	/** The integration's name, such as "linear". */
	integration: string;
	/** Its name for people, such as "Linear". */
	name: string;
	/** The item's name there, such as JOP-121. */
	label: string | null;
	url: string | null;
}

export interface TaskView {
	issue: number;
	title: string;
	url: string;
	updatedAt: string;
	status: TaskStatus;
	error: string | undefined;
	stage: string | undefined;
	/** Where it was asked from. */
	origin: TaskOriginView;
	requester: string | null;
	/** What a task from the console asked for: it has no other page that shows it. */
	request: string | null;
	/** Its first run hasn't saved a state yet, so it takes no reply or approval. */
	pending: boolean;
	thread: ThreadEntry[];
	question: string | null;
	outputs: Record<string, StageOutputs>;
	runs: { url: string; stage: string | null }[];
	costUsd: number;
	progress: StageSegment[];
}

/** One delivery step of a task's spec, a task of its own (step-tasks.ts). */
export interface StepTaskView {
	/** 1 is the first. */
	step: number;
	/** Its tracking issue. */
	issue: number;
	title: string;
	url: string;
	/** Its page in the origin it is mirrored in, such as a Linear sub-issue. */
	origin: RowLink | null;
	/** Null until it is started. */
	status: TaskStatus | null;
	pr: { number: number; url: string; merged: boolean } | null;
	/** Whether it can be started now. */
	startable: boolean;
	/** Why it can't start yet; null when it can, or when it has already. */
	blocked: string | null;
}

/**
 * `GET /api/repos/:owner/:repo/tasks/:issue`: the task with its steps, oldest first, each with its
 * trace, the traces of stages that were cut off, which have no step, and its spec's delivery steps.
 */
export type TaskDetail = TaskView & { delivery: StepTaskView[]; steps: (Omit<StepRecord, "trace_id"> & { trace: StepTrace })[]; interruptedTraces: TraceSummary[] };

/** The fields `taskView` reads from a GitHub issue. */
export interface IssueSummary {
	number: number;
	title: string;
	url: string;
	updatedAt: string;
}

export interface AutomationView {
	id: string;
	name: string;
	provider: string | null;
	event: string | null;
	enabled: boolean;
	description: string;
}

export interface BlueprintView {
	name: string | undefined;
	start: string | undefined;
	defaultWorker: string | undefined;
	stages: {
		name: string;
		worker: string | undefined;
		inputs: string;
		outputs: string;
		routes: { stage: string; when: string }[];
		instructions: string;
	}[];
	workers: { name: string; model: string | null; description: string; instructions: string }[];
}

export interface RunView {
	id: number | undefined;
	url: string | undefined;
	status: string;
	issue: number | null;
	event: string | undefined;
	stage: string | null;
	startedAt: string | null | undefined;
	durationSec: number;
}

export interface PullRequestPanel {
	pr: {
		number: number;
		title: string;
		url: string;
		state: "merged" | "closed" | "draft" | "ready";
		head: string | null;
		fork: boolean;
		files: number;
		additions: number;
		deletions: number;
	} | null;
	checks?: { name: string; state: "pending" | "held" | "passed" | "failed"; url: string | null }[];
	held?: number;
	threads?: {
		open: number;
		latest: { author: string; body: string; path: string | null; line: number | null; url: string }[];
	};
	review?: { id: number; reviewer: string; state: string; submittedAt: string | null | undefined; url: string | undefined } | null;
}

/** A GitHub API call's options. */
export interface CallOptions {
	method?: string;
	body?: unknown;
	accept?: string;
}

/** The GitHub client: `json` gives the parsed body for the caller's schema to check. */
export interface GitHubClient {
	json: (path: string, opts?: CallOptions) => Promise<unknown>;
	text: (path: string) => Promise<string>;
	send: (path: string, opts?: CallOptions) => Promise<Response>;
	/** Where Feanor's own `.factory/` is read from when the repository has no file of its own. */
	defaults?: FactoryDefaults | null;
	/** Records a failure the caller survives, as an `error` activity row (repoClient sets it). */
	report?: (where: string, e: unknown) => void;
}

/** Feanor's `.factory/` defaults: a repository and ref, and a client made when first needed. */
export interface FactoryDefaults {
	repo: string;
	ref: string;
	client: () => Promise<GitHubClient>;
}
