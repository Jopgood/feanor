// The `PreToolUse` hook on `Bash` that keeps the factory from merging (specs/blueprint-harness.md,
// behavior 11). `hooks/settings.json` registers it, and the runner passes that file to every
// `claude` run with `--settings`. It reads the tool call on stdin and exits 2 with a reason to
// block it; Claude Code gives the model the reason. It blocks `gh pr merge`, `gh api` calls to a
// `/merge` or `/merges` endpoint (and the GraphQL merge mutations), and `git push` to the default
// branch. The check after each run (merge-check.ts) catches anything that gets past it.
//
//   FEANOR_DEFAULT_BRANCH  the default branch; else origin/HEAD in the hook's working directory, else `main`
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "../schemas/parse.ts";
import { PreToolUseInput } from "../schemas/hook.ts";
import type { PushContext } from "../types/gates.ts";

export const BLOCKED =
	"Blocked by Feanor: the factory never merges, and never pushes to the default branch. Merging is the requester's job. Leave the pull request open (as a draft unless the stage says otherwise) and say in your message that it is ready to merge.";

/**
 * Splits a shell command into simple commands, each a list of words with quotes removed.
 * Separators are `;`, `&`, `|`, newlines, parentheses and backticks outside quotes, so
 * `a && b`, `$(b)` and `(b)` each give `b` its own command. Good enough to find a command
 * name and its arguments; it doesn't expand variables.
 */
export function commands(line: string): string[][] {
	const out: string[][] = [];
	let words: string[] = [];
	let word = "";
	let inWord = false;
	let quote: "'" | '"' | null = null;
	const endWord = () => {
		if (inWord) words.push(word);
		word = "";
		inWord = false;
	};
	const endCommand = () => {
		endWord();
		if (words.length) out.push(words);
		words = [];
	};
	for (let i = 0; i < line.length; i++) {
		const c = line[i] ?? "";
		if (quote) {
			if (c === quote) quote = null;
			else if (c === "\\" && quote === '"' && i + 1 < line.length) word += line[++i];
			else word += c;
		} else if (c === "'" || c === '"') {
			quote = c;
			inWord = true;
		} else if (c === "\\" && i + 1 < line.length) {
			const n = line[++i];
			if (n !== "\n") {
				word += n;
				inWord = true;
			}
		} else if (/[;&|\n()`]/.test(c)) endCommand();
		else if (/\s/.test(c)) endWord();
		else {
			word += c;
			inWord = true;
		}
	}
	endCommand();
	return out;
}

const WRAPPERS = new Set(["sudo", "env", "command", "exec", "time", "nohup", "nice", "xargs", "builtin"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const name = (word: string) => word.slice(word.lastIndexOf("/") + 1);

/** A command's own words: without leading `VAR=value` assignments and wrappers like `env` or `sudo`. */
function unwrap(words: string[]): string[] {
	let i = 0;
	while (i < words.length) {
		const w = words[i] ?? "";
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || WRAPPERS.has(name(w)) || (i > 0 && w.startsWith("-") && WRAPPERS.has(name(words[i - 1] ?? ""))))
			i++;
		else break;
	}
	return words.slice(i);
}

/** Positional words, skipping each flag in `withValue` and the word after it. */
function positionals(words: string[], withValue: ReadonlySet<string>): string[] {
	const out: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (withValue.has(w)) i++;
		else if (!w.startsWith("-")) out.push(w);
	}
	return out;
}

const MERGE_PATH = /\/merges?\/?(?:\?.*)?$/;
const MERGE_MUTATION = /\b(?:mergePullRequest|enablePullRequestAutoMerge|mergeBranch)\b/;

function ghReason(args: string[]): boolean {
	const pos = positionals(args, new Set(["-R", "--repo"]));
	if (pos[0] === "pr" && pos[1] === "merge") return true;
	if (pos[0] === "api") return args.some((a) => MERGE_PATH.test(a) || MERGE_MUTATION.test(a));
	return false;
}

const PUSH_VALUE = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

function gitPushBlocked(args: string[], ctx: PushContext): boolean {
	const pos = positionals(args, new Set(["-C", "-c"]));
	if (pos[0] !== "push") return false;
	const rest = args.slice(args.indexOf("push") + 1);
	if (rest.some((a) => a === "--all" || a === "--mirror" || a === "--branches")) return true;
	const refspecs = positionals(rest, PUSH_VALUE).slice(1);
	const current = () => ctx.currentBranch();
	if (!refspecs.length) return current() === ctx.defaultBranch;
	return refspecs.some((r) => {
		const spec = r.replace(/^\+/, "");
		const src = spec.includes(":") ? spec.slice(0, spec.indexOf(":")) : spec;
		let dst = spec.includes(":") ? spec.slice(spec.indexOf(":") + 1) : spec;
		if (dst === "HEAD" || dst === "@" || (!spec.includes(":") && (src === "HEAD" || src === "@"))) dst = current() ?? "";
		return dst.replace(/^refs\/heads\//, "") === ctx.defaultBranch;
	});
}

/** True when `command` would merge a pull request or push to the default branch. */
export function blocks(command: string, ctx: PushContext): boolean {
	return commands(command).some((all) => {
		const words = unwrap(all);
		const cmd = name(words[0] ?? "");
		const args = words.slice(1);
		if (SHELLS.has(cmd) || cmd === "eval") {
			const script = cmd === "eval" ? args.join(" ") : args[args.indexOf("-c") + 1];
			return (cmd === "eval" || args.includes("-c")) && script !== undefined && blocks(script, ctx);
		}
		if (cmd === "gh") return ghReason(args);
		if (cmd === "git") return gitPushBlocked(args, ctx);
		if (cmd === "curl") return args.some((a) => /api\.github\.com\//.test(a) && MERGE_PATH.test(a));
		return false;
	});
}

const git = (cwd: string | undefined, args: string[]): string | null => {
	const r = spawnSync("git", args, { cwd, encoding: "utf8" });
	return r.status === 0 ? r.stdout.trim() || null : null;
};

/** The repository's default branch, as the hook can learn it. */
export function defaultBranch(env: Record<string, string | undefined>, cwd: string | undefined): string {
	const set = env.FEANOR_DEFAULT_BRANCH?.trim();
	if (set) return set;
	return git(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])?.replace(/^origin\//, "") ?? "main";
}

/** The hook: reads the tool call, and exits 2 with `BLOCKED` on stderr to block it. */
export function main(stdin: string, env: Record<string, string | undefined> = process.env): number {
	const input = parse(PreToolUseInput, JSON.parse(stdin || "{}"), "PreToolUse hook input");
	const command = input.tool_input?.command;
	if (input.tool_name !== "Bash" || !command) return 0;
	const ctx: PushContext = {
		defaultBranch: defaultBranch(env, input.cwd),
		currentBranch: () => git(input.cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
	};
	if (!blocks(command, ctx)) return 0;
	process.stderr.write(`${BLOCKED}\n`);
	return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(readFileSync(0, "utf8"));
