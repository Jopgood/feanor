// The incident eval end to end (specs/review-measures.md, behaviors 21-29): the command itself, in a
// process of its own, on a real git repository, with a fake `claude`.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { stringify } from "yaml";
import { cloneAt } from "./eval-case.ts";
import { gitIn } from "./git.ts";
import { EvalReport, VerdictsFile } from "./schemas/eval.ts";

const SECRETS = { GH_TOKEN: "workflow-token-Kq8Zt3Wn5Rb7", ANTHROPIC_API_KEY: "anthropic-key-Mc1Bf8Gy3Tn5" };

/** What the fake `claude` does for one case, by pull request number. */
interface Turn {
	/** Its findings: each finding's votes, `false` for "not real". */
	found?: { title?: string; votes: (false | "bug" | "nit")[] }[];
	/** The judge's verdicts, or a text for its file. One entry per try. */
	judge?: (Record<string, unknown>[] | string)[];
	/** Changes to the review's result line. */
	result?: Record<string, unknown>;
	/** Shell the review runs first. */
	probe?: string;
}

const CLAUDE = `
const fs = require("node:fs"), path = require("node:path"), { execSync } = require("node:child_process");
const dir = process.env.FAKE_DIR, args = process.argv.slice(2);
const prompt = args[args.indexOf("-p") + 1];
const pr = /pull\\/(\\d+)/.exec(prompt)[1];
const judge = prompt.startsWith("You are the judge");
const turn = JSON.parse(fs.readFileSync(dir + "/script.json", "utf8"))[pr] || {};
const root = path.dirname(process.cwd());
const files = fs.readdirSync(root + "/input", { recursive: true }).filter((f) => fs.statSync(root + "/input/" + f).isFile());
const sh = (c) => { try { return execSync(c, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { return "failed: " + e.stderr; } };
const record = { pr, judge, prompt, args, env: process.env, input: Object.fromEntries(files.map((f) => [f, fs.readFileSync(root + "/input/" + f, "utf8")])), commits: sh("git -C " + root + "/head log --all --reflog --format=%H").trim().split("\\n"), hook: sh("echo '{\\"tool_name\\":\\"Bash\\",\\"tool_input\\":{\\"command\\":\\"gh pr view 7\\"}}' | node " + process.env.FEANOR_HOOKS_DIR + "/block-merge.ts"), packages: fs.lstatSync(root + "/runner/node_modules").isSymbolicLink(), probe: turn.probe && sh(turn.probe) };
const nth = fs.readdirSync(dir + "/runs").filter((f) => f.startsWith(process.env.FAKE_RUN + "-" + pr + (judge ? "-judge" : "-review"))).length;
fs.writeFileSync(dir + "/runs/" + process.env.FAKE_RUN + "-" + pr + (judge ? "-judge" : "-review") + nth + ".json", JSON.stringify(record));
const write = (f, data) => fs.writeFileSync(root + "/" + f, typeof data === "string" ? data : JSON.stringify(data));
if (judge) {
	const say = (turn.judge || [[]])[nth] || [];
	write("verdicts.json", typeof say === "string" ? say : { verdicts: say.map((v) => ({ known: null, verdict: null, reason: "Because.", ...v })) });
} else {
	const agents = Object.keys(JSON.parse(fs.readFileSync(args[args.indexOf("--agents") + 1], "utf8")));
	const all = (turn.found || []).map((f, i) => ({ id: "n" + (i + 1), lens: "regressions", file: "a.ts", line: 2, title: f.title || "Problem " + (i + 1), detail: "It breaks.", verdict: "bug", severity: "high", votes: f.votes }));
	for (const a of agents.filter((a) => a.startsWith("finder-"))) write("finders/" + a.slice(7) + ".json", { findings: a === "finder-regressions" ? all : [] });
	write("findings.json", { findings: all, dropped: 0 });
	if (all.length) for (const a of agents.filter((a) => a.startsWith("verifier-"))) { const n = Number(a.slice(9)); write("votes/" + n + ".json", { votes: all.map((f) => ({ id: f.id, real: Boolean(f.votes[n - 1]), verdict: f.votes[n - 1] || null, severity: f.votes[n - 1] ? "high" : null, reason: "Checked." })) }); }
}
if (turn.probe && !judge) console.log(JSON.stringify({ type: "user", text: record.probe }));
console.log(JSON.stringify({ type: "result", subtype: "success", result: "done", total_cost_usd: judge ? 0.5 : 3, ...(judge ? {} : turn.result) }, (k, v) => v === null ? undefined : v));
`;

interface Run {
	pr: string;
	judge: boolean;
	prompt: string;
	args: string[];
	env: Record<string, string>;
	input: Record<string, string>;
	commits: string[];
	hook: string;
	packages: boolean;
	probe?: string;
}

/** A repository whose pull requests 7, 8 and 9 each had a bug that main fixed later, with a case for each of `numbers`. */
function world(numbers: readonly number[] = [7]) {
	const dir = mkdtempSync(join(tmpdir(), "eval-"));
	const origin = join(dir, "origin.git");
	const checkout = join(dir, "checkout");
	const git = (cwd: string, ...args: string[]): string => {
		const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
		assert.equal(r.status, 0, r.stderr);
		return r.stdout.trim();
	};
	for (const d of [checkout, join(dir, "fake", "runs"), join(dir, "tmp")]) mkdirSync(d, { recursive: true });
	git(dir, "init", "-q", "--bare", "-b", "main", origin);
	git(checkout, "init", "-q", "-b", "main");
	git(checkout, "remote", "add", "origin", origin);
	const commit = (files: Record<string, string>) => {
		for (const [f, text] of Object.entries(files)) {
			mkdirSync(join(checkout, f, ".."), { recursive: true });
			writeFileSync(join(checkout, f), text);
		}
		git(checkout, "add", "-A");
		git(checkout, "commit", "-q", "-m", "x");
		return git(checkout, "rev-parse", "HEAD");
	};
	const base = commit({ "a.ts": "one\ntwo\n", "AGENTS.md": "the old rules\n", ".factory/factory.yaml": "name: mine\n" });
	const heads = numbers.map((n) => {
		git(checkout, "checkout", "-q", "--detach", base);
		const head = commit({ "a.ts": `one\nbroken ${n}\n` });
		git(checkout, "push", "-q", "origin", `${head}:refs/pull/${n}/head`);
		return head;
	});
	git(checkout, "checkout", "-q", "main");
	const fix = commit({ "a.ts": "one\nthe fix\n", "AGENTS.md": "the new rules, because of the bug\n" });
	git(checkout, "push", "-q", "origin", "main");
	// Only GitHub has the pull requests' commits now, as after a squash.
	git(checkout, "reflog", "expire", "--expire=now", "--all");
	git(checkout, "gc", "-q", "--prune=now");
	const cases = numbers.map((n, i) => ({ pull: `https://github.com/o/r/pull/${n}`, base, head: heads[i], title: `Change ${n}`, description: "What changed.", request: "Please change it.", bugs: [{ id: "x", title: "It breaks", cause: "the hidden cause", fix, fixed_in: "https://github.com/o/r/pull/20" }] }));
	mkdirSync(join(checkout, "evals", "review"), { recursive: true });
	for (const c of cases) writeFileSync(join(checkout, "evals", "review", `pr-${c.pull.split("/").at(-1)}.yaml`), stringify(c));
	const claude = join(dir, "fake", "claude");
	writeFileSync(claude, `#!/usr/bin/env node\n${CLAUDE}`);
	chmodSync(claude, 0o755);
	const out = join(dir, "report");
	let evals = 0;
	return {
		dir,
		checkout,
		out,
		base,
		fix,
		head: heads[0] ?? "",
		run: async (script: Record<number, Turn>, ...args: string[]) => {
			writeFileSync(join(dir, "fake", "script.json"), JSON.stringify(script));
			evals++;
			const { FACTORY_ARTIFACTS: _, ...outer } = process.env;
			const env = { ...outer, ...SECRETS, GITHUB_WORKSPACE: checkout, RUNNER_TEMP: join(dir, "tmp"), FAKE_DIR: join(dir, "fake"), FAKE_RUN: String(evals), FACTORY_CLAUDE_BIN: claude };
			const child = spawn(process.execPath, [join(import.meta.dirname, "eval.ts"), ...args], { cwd: checkout, env });
			let log = "";
			child.stdout.on("data", (c) => (log += String(c)));
			child.stderr.on("data", (c) => (log += String(c)));
			const code = await new Promise<number | null>((r) => child.on("close", r));
			return { code, log };
		},
		runs: () =>
			readdirSync(join(dir, "fake", "runs"))
				.sort()
				.map((f) => JSON.parse(readFileSync(join(dir, "fake", "runs", f), "utf8")) as Run), // The fake's own record.
		report: () => EvalReport.parse(JSON.parse(readFileSync(join(out, "report.json"), "utf8"))),
		verdicts: () => VerdictsFile.parse(JSON.parse(readFileSync(join(out, "verdicts.json"), "utf8"))),
		text: () => readFileSync(join(out, "report.md"), "utf8"),
	};
}

const BUG: ("bug" | false)[] = ["bug", "bug", "bug"];
const CAUGHT: Turn = { found: [{ votes: BUG }], judge: [[{ seq: 1, known: "x" }]] };

describe("the incident eval", { concurrency: 4 }, () => {
	test("the clone holds no commit after the case's head, and doesn't say where it came from", () => {
		const w = world();
		gitIn(w.checkout)("fetch", "--quiet", "origin", "refs/pull/7/head");
		const clone = cloneAt(w.checkout, w.head);
		assert.deepEqual(clone.git("log", "--all", "--reflog", "--format=%H").trim().split("\n"), [w.head, w.base]);
		assert.throws(() => clone.git("cat-file", "-e", w.fix), /git .*failed/);
		// Not even as an unreachable object.
		const objects = clone.git("cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)");
		assert.equal(objects.split("\n").filter((l) => l.startsWith("commit")).length, 2);
		assert.equal(clone.git("remote").trim(), "");
		assert.equal(spawnSync("grep", ["-rlF", w.checkout, clone.dir], { encoding: "utf8" }).stdout, "");
		clone.close();
		assert.equal(existsSync(clone.dir), false);
	});

	test("one case: the review gets the case as it was, only the judge gets the fix, and the report scores it", async () => {
		const w = world();
		const r = await w.run({ 7: { found: [{ votes: BUG }, { votes: BUG }, { votes: ["bug", false, false] }], judge: [[{ seq: 1, known: "x" }, { seq: 2, verdict: "wrong" }, { seq: 3 }]] } }, "--preset", "pipeline", "--out", w.out);
		assert.equal(r.code, 0, r.log);
		const [judge, review] = w.runs();
		assert.ok(judge?.judge && review && !review.judge);

		assert.deepEqual(review.commits, [w.head, w.base]);
		assert.equal(review.input["rules/AGENTS.md"], "the old rules\n");
		assert.match(review.input["diff.patch"] ?? "", /\+broken 7/);
		assert.match(review.input["pull.md"] ?? "", /Change 7[\s\S]*What changed\./);
		assert.match(review.input["request.json"] ?? "", /Please change it\./);
		const shown = JSON.stringify([review.prompt, review.args, review.input, review.env]);
		for (const hidden of ["hidden cause", w.fix, w.checkout, "pull/20", SECRETS.GH_TOKEN]) assert.ok(!shown.includes(hidden), hidden);
		assert.match(review.hook, /Blocked by Feanor: a review only reads/);
		assert.equal(review.packages, false);
		assert.equal(review.args[review.args.indexOf("--max-budget-usd") + 1], "10.00");

		assert.match(judge.input["bugs.json"] ?? "", /hidden cause/);
		assert.match(judge.input["fix-x.patch"] ?? "", /\+the fix/);
		assert.deepEqual(judge.commits, [w.head, w.base]);
		assert.ok(!JSON.stringify([judge.prompt, judge.env]).includes(SECRETS.GH_TOKEN));

		const report = w.report();
		assert.deepEqual([report.preset, report.settings.quorum, report.rules, report.set, report.changed, report.commit], ["pipeline", 2, null, null, false, w.fix]);
		assert.deepEqual(report.cases.map((c) => [c.status, c.cost_usd, c.judge_cost_usd, c.rules, c.saw_checkout]), [["reviewed", 3, 0.5, ["AGENTS.md"], undefined]]);
		assert.match(w.text(), /\| pipeline \| 1 of 1 \(100%\) \| 0 \| 1 of 2 \(50%\) \| \$3\.50 of \$50\.00 \|/);
		assert.match(r.log, /1 of 1 \(100%\)/);
		// Every folder of the run is gone, and the checkout is as it was.
		assert.deepEqual(readdirSync(join(w.dir, "tmp")), []);
		assert.equal(gitIn(w.checkout)("worktree", "list").trim().split("\n").length, 1);
	});

	test("a bug that was found but voted down, or confirmed as a nit, is a near miss", async () => {
		const w = world([7, 8]);
		const r = await w.run({ 7: { found: [{ votes: ["bug", false, false] }], judge: [[{ seq: 1, known: "x" }]] }, 8: { found: [{ votes: ["nit", "nit", "nit"] }], judge: [[{ seq: 1, known: "x" }]] } }, "--out", w.out);
		assert.equal(r.code, 0, r.log);
		assert.match(w.text(), /\| pipeline \| 0 of 2 \(0%\) \| 2 \| No data \|/);
		assert.match(w.text(), /near miss of `x`\*?\*? \(voted down, 1 of 3\)/);
		assert.match(w.text(), /near miss of `x`\*?\*? \(confirmed as nit\)/);
	});

	test("the money runs out: the cases left are not run, and are in no rate", async () => {
		const w = world([7, 8, 9]);
		// $4 pays for one review of at most $2 and its judge. The one after it finds too little left.
		const r = await w.run({ 7: { ...CAUGHT, result: { total_cost_usd: 1.5 } }, 8: CAUGHT, 9: CAUGHT }, "--budget", "4", "--out", w.out);
		assert.equal(r.code, 0, r.log);
		assert.deepEqual(w.report().cases.map((c) => [c.id, c.status]), [["pr-7", "reviewed"], ["pr-8", "not_run"], ["pr-9", "not_run"]]);
		assert.match(w.text(), /1 of 1 \(100%\)/);
		assert.match(w.text(), /- #8 not run: the eval's money ran out before it/);
		assert.equal(w.runs().find((x) => x.pr === "7" && !x.judge)?.args.includes("2.00"), true);
	});

	test("a review stopped by the eval's money is not run; one stopped by its own limit failed", async () => {
		const stop = { result: { subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 2.1 } };
		const w = world();
		const r = await w.run({ 7: stop }, "--budget", "4", "--out", w.out);
		assert.equal(r.code, 1);
		assert.deepEqual(w.report().cases.map((c) => [c.status, c.cost_usd]), [["not_run", 2.1]]);
		const own = world();
		await own.run({ 7: stop }, "--set", "budget_usd=2", "--out", own.out);
		const [c] = own.report().cases;
		assert.equal(c?.status, "failed");
		assert.match(c?.reason ?? "", /the review: it reached its budget of \$2\.00, with \$2\.10 spent/);
	});

	test("a failed review is failed, not a miss, and the other cases go on", async () => {
		const w = world([7, 8]);
		const r = await w.run({ 7: { result: { subtype: "error_during_execution", is_error: true, result: null, errors: [`it broke with ${SECRETS.ANTHROPIC_API_KEY}`] } }, 8: CAUGHT }, "--out", w.out);
		assert.equal(r.code, 0, r.log);
		assert.deepEqual(w.report().cases.map((c) => c.status), ["failed", "reviewed"]);
		assert.match(w.text(), /1 of 1 \(100%\)/);
		assert.match(w.text(), /- #7 failed: the review: .*it broke with \[redacted:/);
		for (const f of readdirSync(w.out)) assert.ok(!readFileSync(join(w.out, f), "utf8").includes(SECRETS.ANTHROPIC_API_KEY), f);
	});

	test("a judge whose file can't be used is asked once more; then the case failed, and can be judged by hand", async () => {
		const w = world([7, 8]);
		const r = await w.run({ 7: { found: [{ votes: BUG }], judge: ["{", [{ seq: 1, known: "x" }]] }, 8: { found: [{ votes: BUG }], judge: [[], [{ seq: 1 }]] } }, "--out", w.out);
		assert.equal(r.code, 0, r.log);
		assert.deepEqual(w.report().cases.map((c) => [c.status, c.judge_cost_usd]), [["reviewed", 1], ["failed", 1]]);
		assert.match(w.text(), /- #8 failed: the judge: finding 1 is a confirmed bug/);
		writeFileSync(join(w.out, "verdicts.json"), JSON.stringify({ ...w.verdicts(), "pr-8": [{ seq: 1, known: null, verdict: "wrong", reason: "By hand." }] }));
		assert.equal((await w.run({}, "--rescore", w.out)).code, 0);
		assert.match(w.text(), /1 of 2 \(50%\) \| 0 \| 1 of 2 \(50%\)/);
	});

	test("--rescore takes edited verdicts and runs nothing; --compare shows what changed", async () => {
		const w = world();
		await w.run({ 7: CAUGHT }, "--out", w.out);
		const before = w.runs().length;
		const later = join(w.dir, "later");
		await w.run({ 7: { found: [{ votes: ["bug", false, false] }], judge: [[{ seq: 1, known: "x" }]] } }, "--set", "review.quorum=3", "--out", later, "--compare", join(w.out, "report.json"));
		const compared = readFileSync(join(later, "report.md"), "utf8");
		assert.match(compared, /- #7 `x`: caught → near miss/);
		assert.match(compared, /- Votes: 2 of 3 → 3 of 3/);
		assert.equal(w.runs().length, before + 2);

		const edit = (v: Record<string, unknown>) => writeFileSync(join(w.out, "verdicts.json"), JSON.stringify({ "pr-7": [{ seq: 1, known: null, reason: "Not the same.", ...v }] }));
		edit({ verdict: "wrong" });
		const r = await w.run({}, "--rescore", w.out);
		assert.equal(r.code, 0, r.log);
		assert.match(w.text(), /\| pipeline \| 0 of 1 \(0%\) \| 0 \| 1 of 1 \(100%\) \| \$3\.50/);
		edit({});
		const bad = await w.run({}, "--rescore", w.out);
		assert.equal(bad.code, 1);
		assert.match(bad.log, /case pr-7: finding 1 is a confirmed bug/);
		assert.match((await w.run({}, "--rescore", w.out, "--set", "effort=high")).log, /can't be used with --set/);
		assert.equal(w.runs().length, before + 2);
	});

	test("--set changes one setting, --rules the rules, and a lens comes from the working tree", async () => {
		const w = world();
		mkdirSync(join(w.checkout, ".factory/lenses"), { recursive: true });
		writeFileSync(join(w.checkout, ".factory/lenses/security.md"), "my changed lens");
		mkdirSync(join(w.dir, "rules"));
		writeFileSync(join(w.dir, "rules/REVIEW.md"), "the rule to test");
		const r = await w.run({ 7: {} }, "--case", "pr-7", "--set", "review.lenses=[security]", "--rules", join(w.dir, "rules"), "--out", w.out);
		assert.equal(r.code, 0, r.log);
		const [review, ...more] = w.runs();
		assert.equal(more.length, 0, "nothing was found, so there is nothing to judge");
		assert.deepEqual([review?.input["rules/REVIEW.md"], review?.input["rules/AGENTS.md"]], ["the rule to test", undefined]);
		const report = w.report();
		assert.deepEqual([report.settings.lenses, report.set, report.changed, report.rules], [["security"], "review.lenses=[security]", true, join(w.dir, "rules")]);
		assert.match(w.text(), /not the case's own/);
	});

	test("a run that names the checkout is flagged", async () => {
		const w = world();
		await w.run({ 7: { ...CAUGHT, probe: `ls ${w.checkout}/evals/review ${w.checkout}/nothing` } }, "--out", w.out);
		assert.equal(w.report().cases[0]?.saw_checkout, true);
		assert.match(w.text(), /Check these by hand/);
	});

	test("a wrong command is refused before anything runs", async () => {
		const w = world();
		mkdirSync(w.out);
		writeFileSync(join(w.out, "report.json"), "{}");
		const refused: [string[], RegExp][] = [
			[["--set", "review.quorum=3", "--set", "effort=high"], /--set can be given once/],
			[["--set", "review.max_rounds=0"], /--set takes <name>=<value>/],
			[["--set", "review.quorum=4"], /no finding could be confirmed/],
			[["--set", "effort=huge"], /effort/],
			[["--preset", "nope"], /Unknown blueprint preset "nope"/],
			[["--case", "nope"], /There is no case "nope"\. The cases are: pr-7/],
			[["--budget", "lots"], /--budget takes an amount/],
			[["--rules", w.dir], /neither AGENTS\.md nor REVIEW\.md/],
			[["--out", w.out], /already holds a report/],
		];
		await Promise.all(
			refused.map(async ([args, why]) => {
				const r = await w.run({}, ...args);
				assert.equal(r.code, 1, args.join(" "));
				assert.match(r.log, why);
			}),
		);
		assert.equal(w.runs().length, 0);
	});
});
