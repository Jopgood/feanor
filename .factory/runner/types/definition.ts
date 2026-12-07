// The loaded factory definition (run-stage.ts `loadFactory`).
import type { AutomationMeta, FactoryFile, Frontmatter, Stage, WorkerMeta } from "../schemas/blueprint.ts";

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
