import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mergeBlueprint } from "./blueprint.ts";
import { buildPrompt, chooseNext, claudeArgs, loadFactory, routes } from "./run-stage.ts";
import { RunnableBlueprint } from "./schemas/blueprint.ts";
import { resolveSettings } from "./settings.ts";

// Feanor's own `.factory/`, with the real presets, workers and stage prompts.
const defaults = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A repository's `.factory/` holding `files`. */
function repo(files: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), "factory-"));
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(join(dir, path, ".."), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
	return dir;
}
const load = (factoryYaml: string, files: Record<string, string> = {}) =>
	loadFactory(repo({ "factory.yaml": factoryYaml, ...files }), defaults);

test("mergeBlueprint: top-level keys replace the preset's, and stages merge by name", () => {
	const preset = {
		worker: "foreman",
		start: { to: "a" },
		stages: {
			a: { worker: "builder", prompt: "do a", to: [{ stage: "b", when: "x" }, { stage: "end" }] },
			b: { worker: "foreman", to: "end" },
		},
	};
	const merged = mergeBlueprint(preset, {
		start: { to: "c" },
		stages: { a: { model: "sonnet", to: "c" }, c: { worker: "mine", to: "end" } },
	});
	assert.deepEqual(merged, {
		preset: "pipeline",
		worker: "foreman",
		start: { to: "c" },
		stages: {
			// The repository's field wins, and `to` is replaced whole.
			a: { worker: "builder", prompt: "do a", model: "sonnet", to: "c" },
			b: { worker: "foreman", to: "end" },
			// A stage only in the repository's blueprint is added.
			c: { worker: "mine", to: "end" },
		},
	});
	// The preset itself is left as it was.
	assert.deepEqual(Object.keys(preset.stages), ["a", "b"]);
	assert.equal(mergeBlueprint(preset).start?.to, "a");
	assert.equal(mergeBlueprint(preset, { preset: "bare" }).preset, "bare");
});

test("presets: with no blueprint the repository gets today's pipeline", () => {
	const bp = load("name: mine\n").factory.blueprint;
	assert.equal(bp?.preset, "pipeline");
	assert.equal(bp?.start?.to, "triage");
	assert.deepEqual(Object.keys(bp?.stages ?? {}), ["triage", "spec", "implement", "review", "breakdown", "handoff"]);
	assert.deepEqual(routes(bp?.stages?.spec ?? {}).map((r) => r.stage), ["implement", "breakdown", "spec"]);
	assert.equal(bp?.stages?.breakdown?.creates, "steps");
	// A repository's own blueprint may still use the old name.
	const old = load("name: mine\nblueprint: { stages: { breakdown: { creates: linear-sub-issues } } }\n").factory.blueprint;
	assert.equal(old?.stages?.breakdown?.creates, "steps");
});

test("presets: one line switches to bare, a single opus stage that routes only to end", () => {
	const def = load("name: mine\nblueprint: { preset: bare }\n");
	const bp = RunnableBlueprint.parse(def.factory.blueprint);
	assert.equal(bp.start.to, "bare");
	assert.deepEqual(Object.keys(bp.stages), ["bare", "review"]);
	const stage = bp.stages.bare ?? {};
	assert.deepEqual(routes(stage), [{ stage: "end", when: "" }]);
	assert.equal(chooseNext(stage, { next: "end" }), "end");
	assert.equal(chooseNext(stage, { next: "wait" }), "wait");
	assert.equal(chooseNext(stage, { next: "handoff" }), "wait");
	assert.match(stage.outputs ?? "", /^pr:/);
	assert.equal(stage.creates, undefined);
	assert.deepEqual(resolveSettings(def, "bare"), { preset: "bare", worker: "bare", model: "opus", effort: null, budget_usd: null });
	// The worker's system prompt is empty, so `claude` keeps its own.
	assert.equal(def.worker("bare").body, "");
	assert.ok(!claudeArgs("p", def.worker("bare").body, { model: "opus", effort: null }).includes("--append-system-prompt"));
	assert.ok(claudeArgs("p", "be a builder", { model: "opus", effort: null }).includes("--append-system-prompt"));
	// The stage prompt is short, and the runner's rules and result format are still appended.
	const prompt = buildPrompt(def, "bare", stage, { issue: 7, request: "fix it", outputs: {}, thread: [] });
	assert.match(prompt, /AGENTS\.md/);
	assert.match(prompt, /draft pull request/);
	assert.match(prompt, /never merge/);
	assert.match(prompt, /`next` is `"wait"` or one of these routes:\n- `end`/);
});

test("presets: stages: { bare: { model } } changes the bare model, and the rest of the stage stays", () => {
	const def = load("name: mine\nblueprint:\n  preset: bare\n  stages:\n    bare:\n      model: sonnet\n      effort: high\n");
	const s = resolveSettings(def, "bare");
	assert.equal(s.model, "sonnet");
	assert.equal(s.effort, "high");
	assert.equal(s.preset, "bare");
	assert.deepEqual(def.factory.blueprint?.stages?.bare?.prompt, { file: "stages/bare.md" });
});

test("presets: a repository's full blueprint keeps working, merged over pipeline's", () => {
	const def = load(`name: mine
blueprint:
  worker: builder
  start:
    to: triage
  stages:
    triage:
      worker: builder
      prompt: Decide.
      to:
        - stage: implement
    implement:
      worker: builder
      prompt: Build it.
      to: handoff
    handoff:
      worker: foreman
      prompt: Report.
`);
	const bp = RunnableBlueprint.parse(def.factory.blueprint);
	assert.equal(bp.preset, "pipeline");
	assert.equal(bp.worker, "builder");
	assert.equal(bp.start.to, "triage");
	assert.equal(bp.stages.triage?.prompt, "Decide.");
	assert.deepEqual(routes(bp.stages.triage ?? {}).map((r) => r.stage), ["implement"]);
	assert.equal(bp.stages.implement?.to, "handoff");
	// Fields the repository left out come from pipeline's stage of the same name.
	assert.match(bp.stages.implement?.outputs ?? "", /^pr:/);
	assert.equal(resolveSettings(def, "implement").model, "opus");
});

test("presets: a repository's own preset file is found first, and can replace one of Feanor's", () => {
	const mine = "start:\n  to: solo\nstages:\n  solo:\n    worker: builder\n    to: end\n";
	assert.deepEqual(Object.keys(load("name: mine\nblueprint: { preset: solo }\n", { "presets/solo.yaml": mine }).factory.blueprint?.stages ?? {}), ["solo"]);
	assert.equal(load("name: mine\n", { "presets/pipeline.yaml": mine }).factory.blueprint?.start?.to, "solo");
});

test("presets: an unknown preset fails with an error that names it", () => {
	assert.throws(() => load("name: mine\nblueprint: { preset: nope }\n"), /Unknown blueprint preset "nope"/);
	assert.throws(() => load("name: mine\nblueprint: { preset: ../factory }\n"), /Unknown blueprint preset "\.\.\/factory"/);
});
