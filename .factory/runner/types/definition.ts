// The loaded factory definition (run-stage.ts `loadFactory`).
import type { AutomationMeta, Effort, Gate, FactoryFile, Frontmatter, Stage, WorkerMeta } from "../schemas/blueprint.ts";
import type { ReviewDefinition } from "./review.ts";

export interface DefinitionFile<M> {
	meta: M;
	body: string;
}

export type ParsedFrontmatter = DefinitionFile<Frontmatter>;

export interface Definition {
	factory: FactoryFile;
	automation: (name: string) => DefinitionFile<AutomationMeta>;
	worker: (name: string) => DefinitionFile<WorkerMeta>;
	prompt: (stage: Stage) => string;
	/** The blueprint's review stages by name, read in full when the job starts. */
	reviews?: Record<string, ReviewDefinition>;
}

/** `{stage, when}` with `when` filled in. */
export interface NormalRoute {
	stage: string;
	when?: string;
	gate?: Gate | undefined;
}

/** The settings one run of a stage uses (settings.ts `resolveSettings`). */
export interface Settings {
	/** The blueprint preset the run's blueprint was merged over. */
	preset: string;
	worker: string;
	model: string;
	effort: Effort | null;
	/** The task's budget in US dollars, with any raise applied; null when off. */
	budget_usd: number | null;
}
