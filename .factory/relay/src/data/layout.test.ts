// Guards for the data layer (specs/data-access-layer.md): SQL only in src/data/, `system` access
// made only at the entry points, and access decided without an integration's table.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** Every non-test `.ts` file under src/, by path from src/. The fakes in testing.ts are tests' own. */
function sources(dir: string = SRC): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
		const path = join(dir, d.name);
		if (d.isDirectory()) return sources(path);
		const name = relative(SRC, path);
		return d.name.endsWith(".ts") && !d.name.endsWith(".test.ts") && name !== "testing.ts" ? [name] : [];
	});
}
const read = (file: string) => readFileSync(join(SRC, file), "utf8");
const inData = (file: string) => file.startsWith("data/");

/** The files that break `rule`; `rule` sees the source with comments removed. */
const offenders = (files: string[], rule: (src: string, file: string) => boolean) =>
	files.filter((f) => rule(read(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""), f));

test("the guard reads the relay's files", () => {
	const files = sources();
	for (const f of ["index.ts", "api.ts", "runner.ts", "log.ts", "data/access.ts", "data/activity.ts"]) assert.ok(files.includes(f), f);
	assert.ok(!files.some((f) => f.endsWith(".test.ts")));
});

test("no SQL statement is prepared outside src/data/", () => {
	assert.deepEqual(offenders(sources(), (src, f) => !inData(f) && src.includes("prepare(")), []);
});

test("a system access is made only by the entry points (index.ts), logging (log.ts) and src/data/", () => {
	const allowed = (f: string) => inData(f) || f === "index.ts" || f === "log.ts";
	assert.deepEqual(offenders(sources(), (src, f) => !allowed(f) && /\bsystemAccess\(/.test(src)), []);
	// Nor is one written out by hand.
	assert.deepEqual(offenders(sources(), (src, f) => !inData(f) && !f.startsWith("types/") && /kind:\s*"system"/.test(src)), []);
});

const INTEGRATION_TABLES = /\b(links|workspaces|sessions|connections|routes|task_origins|step_tasks)\b/;
test("deciding access reads no integration's table", () => {
	assert.deepEqual(offenders(["data/access.ts", "data/user-access.ts"], (src) => INTEGRATION_TABLES.test(src)), []);
});

test("the guard catches what it guards against", () => {
	const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
	assert.ok(strip('env.DB.prepare("SELECT 1")').includes("prepare("));
	assert.ok(!strip("// prepare( in a comment").includes("prepare("));
	assert.ok(/\bsystemAccess\(/.test(strip('handle(systemAccess("x"))')));
	assert.ok(INTEGRATION_TABLES.test("SELECT * FROM links") && INTEGRATION_TABLES.test("SELECT * FROM routes"));
});
