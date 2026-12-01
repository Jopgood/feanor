// Guards the single source of truth: the console's own tokens (src/index.css) must
// match what `registry.json` publishes in the `feanor` style, so there is no drift.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const css = read("../src/index.css");
const registry = JSON.parse(read("../registry.json"));
const style = registry.items.find((i: { name: string }) => i.name === "feanor");

function block(re: RegExp): Record<string, string> {
	const body = css.match(re)?.[1] ?? "";
	return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

test("the feanor style is a registry:style", () => {
	assert.equal(style.type, "registry:style");
});

test("light tokens match :root in index.css", () => {
	assert.deepEqual(style.cssVars.light, block(/:root \{([\s\S]*?)\n\}/));
});

test("theme tokens match @theme inline in index.css (shadcn's own colour mappings aside)", () => {
	const theme = block(/@theme inline \{([\s\S]*?)\n\}/);
	for (const [k, v] of Object.entries(style.cssVars.theme)) assert.equal(theme[k], v, k);
});

test("every registry item file exists and is listed in the style", () => {
	const files = new Set(style.files.map((f: { path: string }) => f.path));
	for (const item of registry.items) {
		for (const f of item.files ?? []) {
			assert.ok(files.has(f.path), `${f.path} is in the feanor style`);
			readFileSync(new URL(`../${f.path}`, import.meta.url));
		}
	}
});

test("fonts and blueprint rules in the style are imported by index.css", () => {
	for (const key of Object.keys(style.css)) {
		const needle = key.startsWith("@import") ? key : key.startsWith(".") ? `${key} {` : null;
		if (needle) assert.ok(css.includes(needle), needle);
	}
});
