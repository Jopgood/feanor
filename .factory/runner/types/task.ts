// What one GitHub Actions event asks the runner to do, and the state it works on.
import type { ResultOption } from "../schemas/claude.ts";
import type { Settings } from "./definition.ts";
import type { GateName } from "./gates.ts";
import type { LinearIssue } from "../schemas/relay.ts";
import type { TaskState } from "../schemas/state.ts";

export interface Task {
	issue: number;
	request?: string;
	reply?: string;
	mention?: boolean;
	stop?: boolean;
	retry?: boolean;
	review?: boolean;
	actor?: string;
	linear?: string;
	agentSession?: string;
	linearThread?: string | null;
	/** The Linear issue's description in the event that started the task. */
	linearDescription?: string;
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

/** What a stage's result maps to in Linear (activity.ts). */
export interface StageReport {
	failed?: boolean;
	next?: string;
	message?: string;
	outputs?: Record<string, unknown>;
	/** Choices offered with a waiting stage's question, recommended first. */
	options?: ResultOption[] | null | undefined;
}

/** One choice of an elicitation's `select` signal: Linear shows `label` and sends `value` as the reply. */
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

/** `createStepIssues`, injectable for tests. */
export type CreateStepIssues = (parentId: string, steps: StepInput[], spec: unknown) => Promise<unknown[]>;

/** What `reviewInput` needs from a `github-review` dispatch. */
export interface ReviewInputArgs {
	pr: number | string;
	review: number | string;
	reviewer: string;
	state?: string | undefined;
	repo?: string | undefined;
}

/** The task's Linear issue read at the start of a run: the issue and whether its description changed, or why it couldn't be read. */
export type CurrentIssue = { issue: LinearIssue; changed: boolean } | { error: string };

/** How `main` posts a stage's message: where the stage went, and what goes with it. */
export interface PostOptions {
	next: string;
	failed?: boolean;
	/** True when the task stops. */
	stop: boolean;
	outputs?: Record<string, unknown>;
	options?: ResultOption[] | { label: string; reply: string }[] | null | undefined;
}
