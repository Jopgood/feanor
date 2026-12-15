// The console's data layer guard (specs/data-access-layer.md, behavior 8): every request goes through
// `src/data/`, and the old polling hooks stay gone.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../", import.meta.url));
const DATA = fileURLToPath(new URL("./", import.meta.url));

function sources(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const path = join(dir, e.name);
		if (e.isDirectory()) return sources(path);
		return /\.tsx?$/.test(e.name) ? [path] : [];
	});
}

const files = sources(SRC).map((path) => ({ path, name: relative(SRC, path), text: readFileSync(path, "utf8") }));
const outside = files.filter((f) => !f.path.startsWith(DATA) && !/\.test\.tsx?$/.test(f.name));

test("no fetch call outside src/data/", () => {
	assert.deepEqual(outside.filter((f) => /\bfetch\s*\(/.test(f.text)).map((f) => f.name), []);
});

test("no /api path outside src/data/", () => {
	assert.deepEqual(outside.filter((f) => /["']\/api\b/.test(f.text)).map((f) => f.name), []);
});

test("no usePoll or useLoad anywhere", () => {
	const self = fileURLToPath(import.meta.url);
	assert.deepEqual(files.filter((f) => f.path !== self && /\b(usePoll|useLoad)\b/.test(f.text)).map((f) => f.name), []);
});

test("the guard reads the console's sources", () => {
	assert.ok(files.some((f) => f.name === join("data", "client.ts")));
	assert.ok(outside.some((f) => f.name === "router.tsx"));
});
