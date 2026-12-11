// The loaded factory definition (run-stage.ts `loadFactory`).
import type { AutomationMeta, Effort, FactoryFile, Frontmatter, Stage, WorkerMeta } from "../schemas/blueprint.ts";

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
}

/** `{stage, when}` with `when` filled in. */
export interface NormalRoute {
	stage: string;
	when?: string;
}

/** The settings one run of a stage uses (settings.ts `resolveSettings`). */
export interface Settings {
	/** The blueprint preset. Only `pipeline` exists until presets ship. */
	preset: string;
	worker: string;
	model: string;
	effort: Effort | null;
	/** The task's budget; off (null) until budgets ship. */
	budget_usd: number | null;
}
