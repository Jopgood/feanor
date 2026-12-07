#!/usr/bin/env node
// Moves a repository that carries a copy of Feanor's `.factory/` onto the reusable workflow.
//
//   node .factory/migrate.ts <repository checkout> <feanor tag> [--feanor-dir <dir>] [--no-pr]
//
// Deletes `.factory/` files byte-identical to Feanor's at that tag, keeps `factory.yaml`, changed
// files and extra files, writes the slim caller `.github/workflows/factory.yml`, and warns about
// each kept file that differs from a default. Then it opens a draft pull request (unless --no-pr).
// `--feanor-dir` uses a checkout of Feanor at the tag instead of cloning it.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plan } from "./runner/types/migrate.ts";

const FEANOR = "https://github.com/Jopgood/feanor.git";
const CALLER = ".github/workflows/factory.yml";

const walk = (dir: string, base: string = dir): string[] =>
	!existsSync(dir) ? [] : readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name), base) : [relative(base, join(dir, e.name))]);

/**
 * Sorts the repository's `.factory/` files against Feanor's. Paths are relative to `.factory/`.
 * `delete`: identical to a default. `changed`: same path as a default, different bytes (kept, warned).
 * `extra`: no default (kept). `factory.yaml` is always kept and never listed.
 */
export function plan(repoDir: string, feanorDir: string): Plan {
	const own = join(repoDir, ".factory");
	const defaults = join(feanorDir, ".factory");
	const out: Plan = { delete: [], changed: [], extra: [] };
	for (const path of walk(own).sort()) {
		if (path === "factory.yaml") continue;
		const theirs = join(defaults, path);
		if (!existsSync(theirs)) out.extra.push(path);
		else if (readFileSync(join(own, path)).equals(readFileSync(theirs))) out.delete.push(path);
		else out.changed.push(path);
	}
	return out;
}

/** Applies the plan and writes the slim caller. Returns the warnings. */
export function migrate(repoDir: string, feanorDir: string): Plan & { warnings: string[] } {
	const p = plan(repoDir, feanorDir);
	const own = join(repoDir, ".factory");
	for (const path of p.delete) rmSync(join(own, path));
	// Drop directories the deletions emptied, deepest first.
	for (const d of [...new Set(p.delete.map((x) => dirname(x)))].sort((a, b) => b.length - a.length))
		for (let cur = d; cur !== "." && existsSync(join(own, cur)) && !readdirSync(join(own, cur)).length; cur = dirname(cur))
			rmdirSync(join(own, cur));
	const caller = readFileSync(join(feanorDir, ".factory/templates/factory-caller.yml"), "utf8");
	mkdirSync(join(repoDir, ".github/workflows"), { recursive: true });
	writeFileSync(join(repoDir, CALLER), caller);
	return {
		...p,
		warnings: p.changed.map((x) => `kept .factory/${x}: differs from Feanor's default; it overrides the default now. Delete it to take Feanor's.`),
	};
}

function sh(cmd: string, args: string[], cwd?: string): string {
	return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

function main(argv: string[]): void {
	const args = argv.slice(2);
	const flag = (n: string) => { const i = args.indexOf(n); return i < 0 ? null : (args.splice(i, 2)[1] ?? null); };
	const noPr = args.includes("--no-pr");
	if (noPr) args.splice(args.indexOf("--no-pr"), 1);
	let feanorDir = flag("--feanor-dir");
	const [repoArg, tag] = args;
	if (!repoArg || !tag) {
		console.error("usage: node .factory/migrate.ts <repository checkout> <feanor tag> [--feanor-dir <dir>] [--no-pr]");
		process.exit(2);
	}
	const repoDir = resolve(repoArg);
	if (!existsSync(join(repoDir, ".git"))) throw new Error(`${repoDir} is not a git checkout`);
	if (!existsSync(join(repoDir, ".factory/factory.yaml"))) throw new Error(`${repoDir} has no .factory/factory.yaml to keep`);
	if (!feanorDir) {
		feanorDir = join(mkdtempSync(join(tmpdir(), "feanor-")), "feanor");
		sh("git", ["clone", "--quiet", "--depth", "1", "--branch", tag, FEANOR, feanorDir]);
	}
	if (!noPr && sh("git", ["status", "--porcelain"], repoDir)) throw new Error(`${repoDir} has uncommitted changes`);

	const branch = `feanor/migrate-${tag}`;
	if (!noPr) sh("git", ["checkout", "-b", branch], repoDir);
	const r = migrate(repoDir, feanorDir);
	console.log(`deleted ${r.delete.length} file(s) identical to Feanor ${tag}; kept ${r.changed.length} changed and ${r.extra.length} extra`);
	for (const w of r.warnings) console.warn(`warning: ${w}`);
	if (noPr) return;

	const note = (title: string, xs: string[]) => (xs.length ? `\n**${title}**\n${xs.map((x) => `- \`.factory/${x}\``).join("\n")}\n` : "");
	const body = `Moves this repository onto Feanor's reusable workflow, at \`${tag}\`. Moving the tag upgrades it; nothing is copied here any more.

- Replaces \`.github/workflows/factory.yml\` with the short caller (\`Jopgood/feanor/.github/workflows/factory.yml@v1\`).
- Deletes \`.factory/\` files identical to Feanor's at \`${tag}\` (${r.delete.length}).
- Keeps \`.factory/factory.yaml\` untouched.
${note("Kept: differs from Feanor's default (an override now)", r.changed)}${note("Kept: not in Feanor", r.extra)}
Merge after the Feanor \`v1\` tag exists.`;
	sh("git", ["add", "-A"], repoDir);
	sh("git", ["commit", "-m", `Use Feanor's reusable workflow at ${tag}`], repoDir);
	sh("git", ["push", "-u", "origin", branch], repoDir);
	console.log(sh("gh", ["pr", "create", "--draft", "--title", `Use Feanor's reusable workflow at ${tag}`, "--body", body], repoDir));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv);
