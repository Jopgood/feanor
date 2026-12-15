// A module resolve hook for the console's tests. The data-table blocks are shadcn registry source
// written for a bundler: `@/lib/delimiters`, `./types`. Node needs a file, so this maps `@/` to
// `src/` and tries `.ts`, then `/index.ts`, for a relative or aliased import with no extension.
// Only plain `.ts` loads this way; a `.tsx` module still needs Vite.
import { existsSync, statSync } from "node:fs";
import type { ResolveHook } from "node:module";
import { fileURLToPath } from "node:url";

const SRC = new URL("../src/", import.meta.url);

const isFile = (url: URL) => existsSync(fileURLToPath(url)) && statSync(fileURLToPath(url)).isFile();

export const resolve: ResolveHook = (specifier, context, next) => {
	const aliased = specifier.startsWith("@/");
	if (!aliased && !specifier.startsWith("./") && !specifier.startsWith("../")) return next(specifier, context);
	const base = aliased ? new URL(specifier.slice(2), SRC) : new URL(specifier, context.parentURL);
	if (isFile(base)) return next(base.href, context);
	for (const suffix of [".ts", "/index.ts"]) {
		const candidate = new URL(`${base.href}${suffix}`);
		if (isFile(candidate)) return next(candidate.href, context);
	}
	return next(specifier, context);
};
