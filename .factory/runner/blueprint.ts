// Blueprint presets: `presets/<name>.yaml` holds one blueprint, and a repository's
// `blueprint:` merges over the one it names. The relay's console view uses the same merge.
import type { Blueprint, Stage } from "./schemas/blueprint.ts";
import type { NormalRoute } from "./types/definition.ts";

export const DEFAULT_PRESET = "pipeline";

/** The preset a blueprint names, or `pipeline`. */
export const presetName = (blueprint: Blueprint | undefined): string => blueprint?.preset ?? DEFAULT_PRESET;

/** The path of a preset's file, relative to a `.factory/` root. */
export const presetPath = (name: string): string => `presets/${name}.yaml`;

/** A preset name is one path segment, so it can't reach outside `presets/`. */
export const isPresetName = (name: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) && !name.includes("..");

/**
 * The repository's blueprint over a preset. Top-level keys replace the preset's. `stages` merge
 * by name: a stage in both gets its fields merged, the repository's field winning (so `to` is
 * replaced whole), and a stage only in the repository's blueprint is added. A stage's `review` merges
 * key by key, so a repository can set only `max_rounds`. A repository's own stage that happens to have
 * the name of a preset's review (it has a `prompt` and a `to`, and no `review`) stays its own, whole.
 * `preset` is set to the name that was resolved.
 */
export function mergeBlueprint(preset: Blueprint, mine: Blueprint = {}): Blueprint {
	const stages = { ...preset.stages };
	for (const [name, stage] of Object.entries(mine.stages ?? {})) {
		const own = !stage.review && stage.prompt !== undefined && stage.to !== undefined;
		const preset = own && stages[name]?.review ? undefined : stages[name];
		stages[name] = { ...preset, ...stage, ...(preset?.review && stage.review && { review: { ...preset.review, ...stage.review } }) };
	}
	return { ...preset, ...mine, preset: presetName(mine), stages };
}

/** Normalizes a stage's `to` into [{ stage, when }]. */
export function routes(stage: Pick<Stage, "to">): NormalRoute[] {
	if (typeof stage.to === "string") return [{ stage: stage.to, when: "" }];
	return stage.to ?? [{ stage: "end", when: "" }];
}
