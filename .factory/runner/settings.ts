// The settings of one run of a stage, resolved in one place. Every caller uses
// `resolveSettings`, so a later layer (org-level settings in the relay) can sit
// between Feanor's defaults and the repository's file without touching them.
import { presetName } from "./blueprint.ts";
import type { Definition, Settings } from "./types/definition.ts";

export const DEFAULT_MODEL = "sonnet";

/**
 * The model comes from the stage, then the worker's frontmatter, then `agentDefaults.model`,
 * then `sonnet`. Effort comes from the stage, then `agentDefaults.effort`, else unset. The budget is
 * the blueprint's `budget_usd`, else off; a requester's raise is applied before the run (budget.ts).
 * Throws when the stage has no worker and the blueprint names none.
 */
export function resolveSettings(def: Pick<Definition, "factory" | "worker">, stageName: string): Settings {
	const blueprint = def.factory.blueprint;
	const stage = blueprint?.stages?.[stageName];
	const worker = stage?.worker ?? blueprint?.worker;
	if (!worker) throw new Error(`Stage "${stageName}" has no worker, and the blueprint names none`);
	const defaults = def.factory.agentDefaults;
	return {
		preset: presetName(blueprint),
		worker,
		model: stage?.model ?? def.worker(worker).meta.model ?? defaults?.model ?? DEFAULT_MODEL,
		effort: stage?.effort ?? defaults?.effort ?? null,
		budget_usd: blueprint?.budget_usd ?? null,
	};
}
