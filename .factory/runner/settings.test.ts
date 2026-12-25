import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeArgs, runClaude } from "./run-stage.ts";
import { resolveSettings } from "./settings.ts";
import type { FactoryFile, WorkerMeta } from "./schemas/blueprint.ts";
import type { Definition } from "./types/definition.ts";

/** A definition with `factory` and workers whose frontmatter is `workers[name]`. */
const def = (factory: FactoryFile, workers: Record<string, WorkerMeta> = {}): Pick<Definition, "factory" | "worker"> => ({
	factory,
	worker: (name) => ({ meta: workers[name] ?? {}, body: `${name} system prompt` }),
});

test("resolveSettings: model from the stage, then the worker, then agentDefaults, then sonnet", () => {
	const blueprint = {
		worker: "foreman",
		stages: { a: { worker: "builder", model: "opus" }, b: { worker: "builder" }, c: {}, d: { worker: "plain" } },
	};
	const d = def({ agentDefaults: { model: "haiku" }, blueprint }, { builder: { model: "sonnet[1m]" } });
	assert.equal(resolveSettings(d, "a").model, "opus");
	assert.equal(resolveSettings(d, "b").model, "sonnet[1m]");
	assert.equal(resolveSettings(d, "d").model, "haiku");
	assert.equal(resolveSettings(def({ blueprint }), "d").model, "sonnet");
	// A stage without a worker uses the blueprint's.
	assert.equal(resolveSettings(d, "c").worker, "foreman");
});

test("resolveSettings: effort from the stage, then agentDefaults, else unset", () => {
	const blueprint = { worker: "w", stages: { a: { effort: "max" as const }, b: {} } };
	assert.equal(resolveSettings(def({ agentDefaults: { effort: "low" }, blueprint }), "a").effort, "max");
	assert.equal(resolveSettings(def({ agentDefaults: { effort: "low" }, blueprint }), "b").effort, "low");
	assert.equal(resolveSettings(def({ blueprint }), "b").effort, null);
});

test("resolveSettings: the pipeline preset and no budget by default, and a stage with no worker fails", () => {
	const s = resolveSettings(def({ blueprint: { stages: { a: { worker: "w" } } } }), "a");
	assert.deepEqual(s, { preset: "pipeline", worker: "w", model: "sonnet", effort: null, budget_usd: null });
	assert.throws(() => resolveSettings(def({ blueprint: { stages: { a: {} } } }), "a"), /Stage "a" has no worker/);
});

test("resolveSettings: the budget comes from blueprint.budget_usd", () => {
	assert.equal(resolveSettings(def({ blueprint: { budget_usd: 25, stages: { a: { worker: "w" } } } }), "a").budget_usd, 25);
});

test("budget_usd and rules parse in factory.yaml, and bad ones fail", async () => {
	const { FactoryFile } = await import("./schemas/blueprint.ts");
	const ok = FactoryFile.parse({ blueprint: { budget_usd: 12.5, rules: [{ name: "migrations", changed: [".factory/relay/migrations/**"] }] } });
	assert.deepEqual(ok.blueprint?.rules, [{ name: "migrations", changed: [".factory/relay/migrations/**"], require: [] }]);
	for (const blueprint of [
		{ budget_usd: 0 },
		{ budget_usd: -5 },
		{ budget_usd: "10" },
		{ rules: [{ name: "x", changed: [] }] },
		{ rules: [{ name: "has space", changed: ["a"] }] },
		{ rules: [{ changed: ["a"] }] },
		{ rules: [{ name: "x", changed: ["a"], require: [""] }] },
	])
		assert.equal(FactoryFile.safeParse({ blueprint }).success, false, JSON.stringify(blueprint));
});

test("traces.images parses in factory.yaml, and is only ever a boolean", async () => {
	const { FactoryFile } = await import("./schemas/blueprint.ts");
	assert.equal(FactoryFile.parse({ traces: { images: true } }).traces?.images, true);
	assert.equal(FactoryFile.parse({}).traces?.images, undefined);
	assert.equal(FactoryFile.safeParse({ traces: { images: "yes" } }).success, false);
});

test("an unknown effort in factory.yaml fails to parse", async () => {
	const { FactoryFile } = await import("./schemas/blueprint.ts");
	assert.equal(FactoryFile.safeParse({ agentDefaults: { effort: "huge" } }).success, false);
	assert.equal(FactoryFile.safeParse({ blueprint: { stages: { a: { effort: "xhigh", model: "opus" } } } }).success, true);
});

test("claudeArgs passes --effort only when it is set", () => {
	const args = claudeArgs("do it", "system", { model: "opus", effort: "high" });
	assert.ok(args.includes("--forward-subagent-text"));
	assert.deepEqual(args.slice(2, 6), ["--model", "opus", "--effort", "high"]);
	assert.ok(!claudeArgs("do it", "system", { model: "opus", effort: null }).includes("--effort"));
});

test("claudeArgs passes --max-budget-usd, in dollars and cents, only with a budget", () => {
	const args = claudeArgs("do it", "system", { model: "opus", effort: null }, 3.5);
	assert.equal(args[args.indexOf("--max-budget-usd") + 1], "3.50");
	assert.ok(!claudeArgs("do it", "system", { model: "opus", effort: null }).includes("--max-budget-usd"));
});

test("runClaude runs FACTORY_CLAUDE_BIN with the resolved settings, and times the run", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "fake-claude-"));
	const argsFile = join(dir, "args");
	const bin = join(dir, "claude");
	const result = JSON.stringify({ type: "result", result: "done", total_cost_usd: 0.42, is_error: false });
	writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\necho '${result}'\n`);
	chmodSync(bin, 0o755);
	const saved = process.env.FACTORY_CLAUDE_BIN;
	process.env.FACTORY_CLAUDE_BIN = bin;
	t.after(() => {
		if (saved === undefined) delete process.env.FACTORY_CLAUDE_BIN;
		else process.env.FACTORY_CLAUDE_BIN = saved;
	});
	const before = Date.now();
	const run = await runClaude("the prompt", def({}), "implement", { preset: "pipeline", worker: "builder", model: "opus", effort: "xhigh", budget_usd: 10 }, undefined, 7.25, { dir });
	const args = readFileSync(argsFile, "utf8").split("\n");
	assert.deepEqual(args.slice(0, 8), ["-p", "the prompt", "--model", "opus", "--effort", "xhigh", "--max-budget-usd", "7.25"]);
	assert.equal(args[args.indexOf("--append-system-prompt") + 1], "builder system prompt");
	assert.equal(run.text, "done");
	assert.equal(run.cost, 0.42);
	assert.equal(run.failed, false);
	assert.ok(Date.parse(run.started_at) >= before - 1000);
	assert.ok(run.duration_ms >= 0);
});
