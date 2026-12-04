import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

// Every repository_dispatch type the relay and runner send. GitHub silently
// drops a dispatch whose type the workflow doesn't list, so no run starts.
function sentTypes() {
	const types = new Set();
	const dirs = [".factory/relay/src", ".factory/runner"];
	for (const dir of dirs)
		for (const f of readdirSync(join(root, dir))) {
			if (!/\.m?js$/.test(f) || f.includes(".test.")) continue;
			const src = readFileSync(join(root, dir, f), "utf8");
			const re = /(?:[dD]ispatch\(env, |event_type: )"([a-z-]+)"|^\s*\w+: "(console-[a-z]+)",$/gm;
			for (const m of src.matchAll(re)) types.add(m[1] ?? m[2]);
		}
	return types;
}

test("the factory workflow listens for every dispatch type the code sends", () => {
	const wf = parse(readFileSync(join(root, ".github/workflows/factory.yml"), "utf8"));
	const listened = new Set(wf.on.repository_dispatch.types);
	const sent = sentTypes();
	assert.ok(sent.has("linear-agent") && sent.has("console-stop"), "the scan found the known types");
	assert.deepEqual([...sent].filter((t) => !listened.has(t)), []);
});

test("the factory workflow takes pnpm's version from one package.json, never a pinned one", () => {
	const wf = parse(readFileSync(join(root, ".github/workflows/factory.yml"), "utf8"));
	const setups = Object.values(wf.jobs).flatMap((j) => j.steps.filter((s) => s.uses?.startsWith("pnpm/action-setup")));
	assert.ok(setups.length > 0);
	// A pinned version conflicts with a repository whose package.json names its own pnpm.
	for (const s of setups) assert.deepEqual(s.with, { package_json_file: ".factory/runner/package.json" });
});

test("the factory workflow installs the runner outside any pnpm workspace", () => {
	const wf = readFileSync(join(root, ".github/workflows/factory.yml"), "utf8");
	// In a repository with pnpm-workspace.yaml, pnpm 11 installs nothing for a
	// folder that isn't one of the workspace's packages, so yaml goes missing.
	const installs = wf.match(/pnpm install --dir \.factory\/runner[^\n]*/g) ?? [];
	assert.ok(installs.length > 0);
	for (const line of installs) assert.match(line, /--ignore-workspace/);
});

test("github-review is a dispatch type and its group keys on the tracking issue", () => {
	const wf = parse(readFileSync(join(root, ".github/workflows/factory.yml"), "utf8"));
	assert.ok(wf.on.repository_dispatch.types.includes("github-review"));
	assert.match(wf.concurrency.group, /github\.event\.client_payload\.issue/);
});

test("the factory workflow doesn't use a personal token", () => {
	const wf = readFileSync(join(root, ".github/workflows/factory.yml"), "utf8");
	assert.doesNotMatch(wf, /FACTORY_GH_TOKEN/);
});
