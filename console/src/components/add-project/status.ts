import type { Tone } from "@feanor/status-badge";

/** A step's state, read from live data on every visit. */
export type StepStatus = "done" | "todo" | "blocked" | "error" | "optional" | "skipped";

export const STEP_TONE: Record<StepStatus, { tone: Tone; label: string }> = {
	done: { tone: "green", label: "Done" },
	todo: { tone: "amber", label: "To do" },
	blocked: { tone: "red", label: "Blocked" },
	error: { tone: "red", label: "Error" },
	optional: { tone: "grey", label: "Optional" },
	skipped: { tone: "grey", label: "Skipped" },
};

/** The text to show for a failed action. */
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
