// What one GitHub Actions event asks the runner to do, and the state it works on.
import type { ResultOption } from "../schemas/claude.ts";
import type { Settings } from "./definition.ts";
import type { StartedBy } from "./feedback.ts";
import type { GateName } from "./gates.ts";
import type { FactoryEventPayload } from "../schemas/factory-event.ts";
import type { OriginItem, SubIssue } from "../schemas/relay.ts";
import type { TaskOrigin, TaskState } from "../schemas/state.ts";

export interface Task {
	issue: number;
	request?: string;
	reply?: string;
	mention?: boolean;
	stop?: boolean;
	retry?: boolean;
	review?: boolean;
	/** The review on GitHub that started it. */
	startedBy?: StartedBy;
	actor?: string;
	/** Where this event came from. Unset when it was typed elsewhere (the console, a review): the task keeps its own. */
	origin?: TaskOrigin;
}

/** A `factory-event`, or an older dispatch read as one (legacy.ts), which may not know the task's origin. */
export interface TaskEvent extends Pick<FactoryEventPayload, "kind" | "via" | "author" | "text" | "attachments" | "item"> {
	issue: number;
	origin?: TaskOrigin;
}

/** A task's state and the id of the comment holding it. */
export interface SavedState {
	commentId: number | undefined;
	state: TaskState;
}

/** The fields of a comment `readState` looks at. */
export interface StateComment {
	id?: number;
	body?: string | null;
}

export interface ClaudeRun {
	text: string;
	cost: number;
	failed: boolean;
	/** The result line's `subtype`. */
	subtype?: string | undefined;
	/** Why it failed, when it did. Not redacted. */
	error?: string | undefined;
	/** The most this run was allowed to cost, or null with no limit. */
	limit?: number | null;
	/** ISO 8601, when `claude` started. */
	started_at: string;
	duration_ms: number;
	/** The captured trace, for `finishTrace` (trace-upload.ts). */
	trace?: { id: string; dir: string };
}

/** What `stepRecord` (trace.ts) needs besides the settings. */
export interface TraceInput {
	issue: number;
	linear: string | null | undefined;
	stage: string;
	runUrl: string;
	settings: Settings;
	run: ClaudeRun;
	/** The route the stage took, or `wait`. */
	next: string;
	/** The gate that decided the step, if any. */
	gate?: GateName | null;
}

export interface Upload {
	url: string;
	path: string;
}

/** What a stage's result maps to in the origin's conversation (activity.ts). */
export interface StageReport {
	failed?: boolean;
	next?: string;
	message?: string;
	outputs?: Record<string, unknown>;
	/** Choices offered with a waiting stage's question, recommended first. */
	options?: ResultOption[] | null | undefined;
}

/** One choice of an elicitation: the origin shows `label` and sends `value` as the reply. */
export interface ActivityOption {
	label: string;
	value: string;
}

export interface Activity {
	type: "error" | "elicitation" | "response" | "thought";
	body: string;
	/** Only on an elicitation: shown as choices to select. */
	options?: ActivityOption[];
}

export interface MentionConfig {
	names?: string[];
	appUserId?: string | undefined;
}

export interface StepInput {
	title: string;
	description?: unknown;
}

/** The outputs the runner adds to a stage that lists steps: the steps' issues, where to start them, and why some have no mirror in the origin. */
export type StepIssues = {
	sub_issues: SubIssue[];
	/** The task's page in the console, with its steps. An older relay sends none. */
	steps_url?: string;
	mirror_error?: string;
};

/** `createStepIssues`, injectable for tests. */
export type CreateStepIssues = (task: Pick<TaskState, "issue" | "origin">, steps: StepInput[], spec: unknown) => Promise<StepIssues>;

/** Sends one event for the task to the relay's `/runner/event`. */
export type SendEvent = (event: { kind: "question" | "task_done" | "task_failed" } | { kind: "pull_request_ready"; pr: string }) => Promise<void>;

/** The events of one run (output-events.ts). */
export interface OutputEvents {
	/** Sends what a stage's end changed. */
	settled(state: Pick<TaskState, "failed" | "waiting" | "done" | "stopped" | "outputs">): Promise<void>;
}

/** What `reviewInput` needs from a `github-review` dispatch. */
export interface ReviewInputArgs {
	pr: number | string;
	review: number | string;
	reviewer: string;
	state?: string | undefined;
	repo?: string | undefined;
}

/** The item the task was asked on, read from its origin at the start of a run: the item and whether its description changed, or why it couldn't be read. */
export type CurrentIssue = { issue: OriginItem; changed: boolean } | { error: string };

/** How `main` posts a stage's message: where the stage went, and what goes with it. */
export interface PostOptions {
	next: string;
	failed?: boolean;
	/** True when the task stops. */
	stop: boolean;
	outputs?: Record<string, unknown>;
	options?: ResultOption[] | { label: string; reply: string }[] | null | undefined;
}
