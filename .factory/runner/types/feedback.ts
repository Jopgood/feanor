// Recording a person's review of a pull request, and what a run does about it (feedback.ts).
import type { FeedbackResponse } from "../schemas/feedback.ts";
import type { StageOutputs } from "../schemas/state.ts";
import type { GhFn, RelayOptions } from "./io.ts";

/** The review that started a run, by its IDs on GitHub. */
export interface StartedBy {
	pr: number;
	review: number;
}

export interface FeedbackContext extends StartedBy {
	repo: string;
	/** The task's tracking issue. */
	issue: number;
	gh: GhFn;
	/** The repository's checkout. */
	checkout: string;
	relay?: RelayOptions;
}

/** None of these throws: a failure is a warning. */
export interface StageFeedback {
	/** Stores the review's own comments. */
	recordReview: () => Promise<void>;
	/** What the next stage can settle, or null when there is nothing. */
	read: () => Promise<FeedbackResponse | null>;
	/** Stores what a stage said about what it was `shown`. */
	recordStage: (outputs: Pick<StageOutputs, "outcomes" | "comments">, shown: FeedbackResponse, traceId: string | null) => Promise<void>;
}
