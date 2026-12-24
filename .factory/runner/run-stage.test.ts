import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	agentSessionFor,
	buildPrompt,
	chooseNext,
	claudeArgs,
	decideStep,
	HOOK_SETTINGS,
	HOOKS_DIR,
	runClaude,
	consoleTask,
	resumeState,
	isEnabled,
	loadFactory,
	makeResolver,
	mergeFactory,
	resolveTask,
	extractResult,
	linearUploads,
	matchesFilter,
	reviewInput,
	parseFrontmatter,
	readState,
	routes,
	writeState,
} from "./run-stage.ts";
import { Blueprint } from "./schemas/blueprint.ts";
import type { GitHubEvent } from "./schemas/github.ts";
import type { TaskState } from "./schemas/state.ts";
import { stepRecord } from "./trace.ts";
import { parse as parseYaml } from "yaml";
import * as z from "zod";
import { parse } from "./schemas/parse.ts";

const spec = {
	to: [
		{ stage: "implement", when: "approved" },
		{ stage: "spec", when: "feedback" },
	],
};

test("routes normalizes string and list forms", () => {
	assert.deepEqual(routes({ to: "end" }), [{ stage: "end", when: "" }]);
	assert.equal(routes(spec).length, 2);
});

test("chooseNext keeps the worker on the blueprint", () => {
	assert.equal(chooseNext(spec, { next: "implement" }), "implement");
	assert.equal(chooseNext(spec, { next: "wait" }), "wait");
	assert.equal(chooseNext(spec, { next: "deploy" }), "wait");
	assert.equal(chooseNext(spec, null), "wait");
	assert.equal(chooseNext({ to: "handoff" }, {}), "handoff");
});

test("extractResult takes the last json block", () => {
	const text =
		'```json\n{"next":"spec"}\n```\nthen\n```json\n{"next":"implement","outputs":{"pr":"x"}}\n```';
	assert.equal(extractResult(text)?.next, "implement");
	assert.equal(extractResult("no block"), null);
	assert.equal(extractResult("```json\n{oops\n```"), null);
});

test("extractResult reads a waiting stage's options, and drops malformed ones", () => {
	const options = [{ label: "Go with the recommendations", reply: "go with the recommendations" }];
	const ok = extractResult(`\`\`\`json\n${JSON.stringify({ next: "wait", message: "Which?", options })}\n\`\`\``);
	assert.deepEqual(ok?.options, options);
	const bad = extractResult('```json\n{"next":"wait","message":"Which?","options":[{"label":"x"}]}\n```');
	assert.equal(bad?.next, "wait");
	assert.equal(bad?.message, "Which?");
	assert.equal(bad?.options, undefined);
});

test("state round-trips through a comment, even with -- in it", () => {
	const state = {
		issue: 3,
		next: "spec",
		waiting: "spec",
		request: "a -- b -->",
	};
	const body = writeState(state);
	assert.ok(!body.slice(0, body.indexOf("-->")).includes("--", 25));
	assert.deepEqual(
		readState([
			{ id: 1, body: "hi" },
			{ id: 9, body },
		]),
		{
			commentId: 9,
			state,
		},
	);
	assert.equal(readState([{ id: 1, body: "hi" }]), null);
});

test("matchesFilter checks every payload key", () => {
	const f = { type: ["issue.created", "issue.regressed"] };
	assert.ok(matchesFilter(f, { type: "issue.created" }));
	assert.ok(!matchesFilter(f, { type: "test" }));
});

test("parseFrontmatter splits meta and body", () => {
	const { meta, body } = parseFrontmatter(
		"---\nagentType: FOREMAN\n---\n# Foreman\n",
	);
	assert.equal(meta.agentType, "FOREMAN");
	assert.equal(body, "# Foreman");
});

test("linearUploads finds Linear upload links once each", () => {
	const a = "https://uploads.linear.app/abc/def/mock.png";
	const text = `See ![mock](${a}) and [file](${a}), not https://linear.app/x.`;
	assert.deepEqual(linearUploads(text), [a]);
	assert.deepEqual(linearUploads("nothing here"), []);
});

test("state.ts is shared and run-stage re-exports it", async () => {
	const st = await import("./state.ts");
	assert.equal(st.readState, readState);
	assert.equal(st.writeState, writeState);
	assert.deepEqual(
		st.runEntries({ runs: ["https://x/1", { url: "https://x/2", stage: "spec" }] }),
		[
			{ url: "https://x/1", stage: null },
			{ url: "https://x/2", stage: "spec" },
		],
	);
	assert.deepEqual(st.runEntries({}), []);
});

test("consoleTask turns console events into tasks", () => {
	const p = { issue: 9, actor: "James", text: " Use both menus " };
	assert.deepEqual(consoleTask("console-reply", p), {
		issue: 9,
		actor: "James",
		reply: "James (in console): Use both menus",
		mention: true,
	});
	assert.equal(consoleTask("console-approve", p)?.reply, "James (in console): approved");
	// A retry is no message from the requester: the stage re-runs from the saved thread.
	assert.deepEqual(consoleTask("console-retry", p), { issue: 9, retry: true, actor: "James" });
	assert.deepEqual(consoleTask("console-stop", p), { issue: 9, stop: true, actor: "James" });
	// Empty replies, a missing actor and a missing issue are refused.
	assert.equal(consoleTask("console-reply", { ...p, text: "  " }), null);
	assert.equal(consoleTask("console-reply", { ...p, actor: "" }), null);
	assert.equal(consoleTask("console-stop", { actor: "James" }), null);
});

test("resumeState: a reply resumes the waiting stage, and a retry re-runs the stage a run left", () => {
	const waiting: TaskState = { issue: 9, next: "bare", waiting: "bare", thread: [{ from: "factory/bare", text: "Name?" }], outputs: {}, stopped: true };
	const reply = resumeState(waiting, { issue: 9, reply: "James (in console): itemCount", mention: true });
	assert.ok(typeof reply !== "string");
	assert.deepEqual([reply.next, reply.waiting, reply.stopped], ["bare", null, false]);
	assert.deepEqual(reply.thread?.at(-1), { from: "requester", text: "James (in console): itemCount" });
	assert.equal(waiting.thread?.length, 1, "the saved state isn't changed");

	// The reply was saved, then the run was stopped or died: neither waiting nor failed.
	const left: TaskState = { ...waiting, waiting: null, thread: reply.thread };
	const retry = resumeState(left, { issue: 9, retry: true, actor: "James" });
	assert.ok(typeof retry !== "string");
	assert.equal(retry.next, "bare");
	assert.deepEqual(retry.thread, reply.thread, "a retry adds nothing to the thread");
	// A failed stage is the one retried.
	const failed = resumeState({ ...left, next: "handoff", failed: { stage: "implement", error: "e" } }, { issue: 9, retry: true });
	assert.equal(typeof failed !== "string" && failed.next, "implement");

	assert.equal(resumeState(left, { issue: 9 }), "#9 already has a task.");
	assert.equal(resumeState(left, { issue: 9, reply: "a comment" }), "Comment is not for the factory.");
});

test("resolveTask routes console events and honours enabled: false", () => {
	const def = {
		automation: () => ({
			meta: {
				enabled: true,
				triggers: [{ filter: { labels: ["factory"], webhook_ids: ["error-monitor"] } }],
			},
			body: "body",
		}),
	};
	const dispatch = (action: string, client_payload: unknown): GitHubEvent => ({ action, client_payload });
	assert.equal(
		resolveTask(dispatch("console-stop", { issue: 4, actor: "J" }), "repository_dispatch", def)?.stop,
		true,
	);
	const labeled = { action: "labeled", label: { name: "factory" }, issue: { number: 2, user: { login: "a" }, html_url: "u", title: "t" } };
	assert.equal(resolveTask(labeled, "issues", def)?.issue, 2);
	assert.equal(isEnabled({}), true);
	assert.equal(isEnabled({ enabled: false }), false);
});

test("extractResult gives null for a block missing next, and logs the field", () => {
	const logs: string[] = [];
	const text = 'Done.\n```json\n{"outputs":{"pr":"x"},"message":"hi"}\n```';
	assert.equal(extractResult(text, (l) => logs.push(l)), null);
	assert.equal(logs.length, 1);
	assert.match(logs[0] ?? "", /^::warning::worker result block: [\s\S]*at next/);
	// The stage then waits on a human, unless it has only one route.
	assert.equal(chooseNext(spec, extractResult(text, () => {})), "wait");
});

test("extractResult keeps code fences inside the message", () => {
	const message = "Run:\n```bash\npnpm dev\n```\nand see ```json\n{}\n``` too.";
	const text = `Done.\n\n\`\`\`json\n${JSON.stringify({ next: "handoff", message }, null, 2)}\n\`\`\``;
	assert.deepEqual(extractResult(text), { next: "handoff", message });
});

test("fetchLinearUploads downloads through the relay and never reads LINEAR_API_KEY", async () => {
	const { fetchLinearUploads } = await import("./run-stage.ts");
	const { mkdtempSync, readFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const url = "https://uploads.linear.app/x/y.png";
	const state = { linear: "L", request: `see ${url}`, thread: [] };
	const base = { RUNNER_TEMP: mkdtempSync(join(tmpdir(), "up-")), ACTIONS_ID_TOKEN_REQUEST_URL: "https://tok.example/", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "r", LINEAR_API_KEY: "k" };
	const calls: { u: string; init?: RequestInit | undefined }[] = [];
	const fetchFn = async (u: string, init?: RequestInit) => {
		calls.push({ u: String(u), init });
		if (String(u).startsWith("https://tok.example")) return Response.json({ value: "jwt" });
		if (String(u).startsWith("https://r.example/runner/attachment"))
			return new Response("relay-bytes", { headers: { "content-type": "image/png" } });
		return new Response("key-bytes", { headers: { "content-type": "image/png" } });
	};
	const env = { ...base, FEANOR_RELAY_URL: "https://r.example" };
	const files = await fetchLinearUploads(state, { env, fetchFn, dry: false });
	assert.equal(files.length, 1);
	assert.equal(readFileSync(files[0]?.path ?? "", "utf8"), "relay-bytes");
	const rc = calls.find((c) => c.u.startsWith("https://r.example/runner/attachment"));
	assert.equal(rc?.u, `https://r.example/runner/attachment?url=${encodeURIComponent(url)}`);
	assert.equal(new Headers(rc?.init?.headers).get("Authorization"), "Bearer jwt");
	assert.ok(!calls.some((c) => c.u === url));
	// Relay refuses: a warning, not a throw, and no fallback to the key.
	calls.length = 0;
	const refuse = async (u: string, init?: RequestInit) =>
		String(u).startsWith("https://r.example/runner/attachment") ? new Response("no", { status: 403 }) : fetchFn(u, init);
	assert.deepEqual(await fetchLinearUploads(state, { env, fetchFn: refuse, dry: false }), []);
	assert.ok(!calls.some((c) => c.u === url));
	// No relay: nothing to do.
	assert.deepEqual(await fetchLinearUploads(state, { env: base, fetchFn, dry: false }), []);
});

test("reviewInput builds the review with path, line, hunk and body, across pages", () => {
	const answers: Record<string, unknown> = {
		"api repos/o/r/pulls/7": { html_url: "https://github.com/o/r/pull/7", head: { ref: "feat/x" } },
		"api repos/o/r/pulls/7/reviews/55": { body: "Please fix" },
	};
	const ghFn = (args: string[]) => {
		const key = args.join(" ");
		if (args.includes("--paginate")) {
			assert.ok(key.includes("pulls/7/reviews/55/comments"));
			return JSON.stringify([
				[{ path: "a.js", line: 3, diff_hunk: "@@ -1 +1 @@\n+x", body: "rename", user: { login: "jim" } }],
				[{ path: "b.js", line: null, original_line: 9, diff_hunk: "@@ h", body: "why?", user: { login: "jim" } }],
			]);
		}
		return JSON.stringify(answers[key]);
	};
	const text = reviewInput({ pr: 7, review: 55, reviewer: "jim", state: "changes_requested", repo: "o/r" }, ghFn);
	assert.match(text, /^@jim \(review on https:\/\/github.com\/o\/r\/pull\/7, changes_requested\)/);
	assert.match(text, /feat\/x/);
	assert.match(text, /Please fix/);
	assert.match(text, /a\.js:3[\s\S]*\+x[\s\S]*rename/);
	assert.match(text, /b\.js:9[\s\S]*why\?/);
	const big = reviewInput({ pr: 7, review: 55, reviewer: "jim", state: "commented", repo: "o/r" }, (a: string[]) => (a.includes("--paginate") ? "[]" : JSON.stringify({ body: "x".repeat(70000) })));
	assert.ok(big.length < 60100 && big.endsWith("[truncated]"));
});

test("resolveTask turns a github-review dispatch into a reply addressed to the factory", () => {
	const none = { automation: () => ({ meta: {}, body: "" }) };
	const event = { action: "github-review", client_payload: { issue: 5, pr: 7, review: 55, reviewer: "jim", state: "commented" } };
	const fake = (a: string[]) => (a.includes("--paginate") ? "[]" : "{}");
	const t = resolveTask(event, "repository_dispatch", none, fake);
	assert.equal(t?.issue, 5);
	assert.equal(t?.mention, true);
	assert.equal(t?.review, true);
	assert.match(t?.reply ?? "", /^@jim \(review on /);
	assert.match(t?.request ?? "", /pull request #7/);
	assert.equal(resolveTask({ action: "github-review", client_payload: { issue: 5 } }, "repository_dispatch", none, fake), null);
});

function tree(files: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), "factory-"));
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(join(dir, path, ".."), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
	return dir;
}

test("resolve: the repository's file wins over the default", () => {
	const repo = tree({ "stages/a.md": "mine" });
	const defaults = tree({ "stages/a.md": "theirs" });
	assert.equal(makeResolver(repo, defaults)("stages/a.md"), join(repo, "stages/a.md"));
});

test("resolve: falls back to the default", () => {
	const repo = tree({});
	const defaults = tree({ "stages/a.md": "theirs" });
	assert.equal(makeResolver(repo, defaults)("stages/a.md"), join(defaults, "stages/a.md"));
});

test("resolve: both roots the same directory", () => {
	const dir = tree({ "stages/a.md": "same" });
	assert.equal(makeResolver(dir, dir)("stages/a.md"), join(dir, "stages/a.md"));
});

const yaml = (name: string, blueprint?: string) =>
	`name: ${name}\n${blueprint ? `blueprint:\n  start:\n    to: ${blueprint}\n` : ""}`;
/** A minimal pipeline preset for the defaults root. */
const PIPELINE = "start:\n  to: triage\nstages:\n  triage:\n    worker: builder\n";

test("blueprint merge: repo name kept, the pipeline preset when repo has no blueprint", () => {
	const defaults = tree({ "factory.yaml": yaml("feanor"), "presets/pipeline.yaml": PIPELINE });
	const repo = tree({ "factory.yaml": yaml("mine") });
	const { factory } = loadFactory(repo, defaults);
	assert.equal(factory.name, "mine");
	assert.equal(factory.blueprint?.start?.to, "triage");
	assert.equal(factory.blueprint?.preset, "pipeline");
});

test("blueprint merge: a repo's top-level blueprint key replaces the preset's", () => {
	const defaults = tree({ "factory.yaml": yaml("feanor"), "presets/pipeline.yaml": PIPELINE });
	const repo = tree({ "factory.yaml": yaml("mine", "custom") });
	const bp = loadFactory(repo, defaults).factory.blueprint;
	assert.equal(bp?.start?.to, "custom");
	assert.deepEqual(Object.keys(bp?.stages ?? {}), ["triage"]);
	assert.deepEqual(mergeFactory({ a: 1, b: { x: 1 } }, { b: { y: 2 } }), { a: 1, b: { y: 2 } });
});

test("loadFactory reads workers and prompt.file through both roots", () => {
	const defaults = tree({
		"factory.yaml": "name: f\n",
		"presets/pipeline.yaml": "stages:\n  s:\n    prompt:\n      file: stages/s.md\n",
		"stages/s.md": "default stage",
		"workers/w/worker.md": "---\nmodel: x\n---\ndefault worker",
	});
	const repo = tree({ "factory.yaml": "name: mine\n", "workers/w/worker.md": "---\nmodel: y\n---\nmine" });
	const def = loadFactory(repo, defaults);
	assert.equal(def.prompt(def.factory.blueprint?.stages?.s ?? {}), "default stage");
	assert.equal(def.worker("w").body, "mine");
});

test("loadFactory fails clearly when the repository has no factory.yaml", () => {
	const defaults = tree({ "factory.yaml": yaml("feanor", "triage") });
	assert.throws(() => loadFactory(tree({}), defaults), /No factory\.yaml/);
});

test("a run without its own Linear session keeps the task's, so it doesn't post plain comments", () => {
	const saved = { state: { agentSession: "sess-1" } };
	// A GitHub review or console action brings no session: keep the task's.
	assert.equal(agentSessionFor({ review: true }, saved), "sess-1");
	assert.equal(agentSessionFor({ retry: true }, saved), "sess-1");
	// A run from a Linear session uses that session, even if the task had another.
	assert.equal(agentSessionFor({ agentSession: "sess-2" }, saved), "sess-2");
	// A task that never had one, or a new task, has none.
	assert.equal(agentSessionFor({ review: true }, { state: {} }), null);
	assert.equal(agentSessionFor({ review: true }, undefined), null);
});

// ---------- gates (specs/blueprint-harness.md, behaviors 10–16) ----------

const gatedSpec = {
	to: [
		{ stage: "implement", when: "approved", gate: "approval" as const },
		{ stage: "spec", when: "feedback" },
	],
};
const asked = (...replies: string[]) => ({
	thread: [{ from: "factory/spec", text: "Approve the spec?" }, ...replies.map((text) => ({ from: "requester", text }))],
});
const ok = { failed: false };

test("approval gate: an explicit approval since the stage waited passes", () => {
	for (const reply of ["J (in console): approved", "J (in Linear): Approved.", "@j: approved"]) {
		const d = decideStep({ name: "spec", stage: gatedSpec, state: asked(reply), run: ok, result: { next: "implement", message: "On to implement." } });
		assert.deepEqual(d, { next: "implement", gate: null, stop: false, message: "On to implement.", options: null }, reply);
	}
});

test("approval gate: without an approval the stage waits, asks with an Approve option, and records gate:approval", () => {
	const state = asked("@j: looks great, go ahead");
	const d = decideStep({ name: "spec", stage: gatedSpec, state, run: ok, result: { next: "implement", message: "Approved, implementing." } });
	assert.equal(d.next, "wait");
	assert.equal(d.gate, "approval");
	assert.equal(d.stop, false);
	assert.deepEqual(d.options, [{ label: "Approve", reply: "approved" }]);
	assert.match(d.message, /needs your approval/);
	// The first time through, the stage has never waited, so nothing has approved it.
	assert.equal(decideStep({ name: "spec", stage: gatedSpec, state: { thread: [] }, run: ok, result: { next: "implement" } }).gate, "approval");
	// The step is traced with the gate as its result, and counts as a question.
	const settings = { preset: "pipeline", worker: "builder", model: "opus", effort: null, budget_usd: null };
	const run = { text: "", cost: 1, failed: false, started_at: "2026-12-11T10:00:00.000Z", duration_ms: 5 };
	const r = stepRecord({ issue: 1, linear: null, stage: "spec", runUrl: "u", settings, run, next: d.next, gate: d.gate });
	assert.equal(r.result, "gate:approval");
	assert.equal(r.questions, 1);
});

test("approval gate: feedback and ungated routes are untouched", () => {
	// Feedback: the worker routes back to spec, which isn't gated, and re-runs on it.
	const fb = decideStep({ name: "spec", stage: gatedSpec, state: asked("@j: rename the file"), run: ok, result: { next: "spec" } });
	assert.deepEqual([fb.next, fb.gate], ["spec", null]);
	// Waiting is never gated.
	const w = decideStep({ name: "spec", stage: gatedSpec, state: asked(), run: ok, result: { next: "wait", message: "Approve?" } });
	assert.deepEqual([w.next, w.gate, w.message], ["wait", null, "Approve?"]);
	// A failed run waits as before.
	const f = decideStep({ name: "spec", stage: gatedSpec, state: asked(), run: { failed: true }, result: null, runUrl: "https://run" });
	assert.equal(f.next, "wait");
	assert.match(f.message, /did not finish cleanly.*https:\/\/run/);
});

test("merge gate: a merge found after the run stops the task with gate:merge", () => {
	const merged = { number: 7, html_url: "https://github.com/o/r/pull/7", merge_commit_sha: "b", merged_by: { login: "feanor[bot]" } };
	const d = decideStep({
		name: "implement",
		stage: { to: "handoff" },
		state: { thread: [] },
		run: ok,
		result: { next: "handoff", message: "Merged as asked." },
		merge: { found: { commit: "b", pulls: [merged] }, branch: "main" },
	});
	assert.equal(d.stop, true);
	assert.equal(d.gate, "merge");
	assert.match(d.message, /never merges/);
	assert.match(d.message, /`main` moved to/);
	assert.match(d.message, /pull\/7 was merged by `feanor\[bot\]`/);
	// Even a route that would otherwise be approved: the merge wins.
	const g = decideStep({ name: "spec", stage: gatedSpec, state: asked("@j: approved"), run: ok, result: { next: "implement" }, merge: { found: { commit: "b", pulls: [] }, branch: "main" } });
	assert.equal(g.gate, "merge");
	const settings = { preset: "pipeline", worker: "builder", model: "opus", effort: null, budget_usd: null };
	const run = { text: "", cost: 1, failed: false, started_at: "2026-12-11T10:00:00.000Z", duration_ms: 5 };
	const r = stepRecord({ issue: 1, linear: null, stage: "implement", runUrl: "u", settings, run, next: d.next, gate: d.gate });
	assert.deepEqual([r.result, r.questions], ["gate:merge", 0]);
});

test("rule gate: a pull request that breaks a rule makes the stage wait with gate:rule:<name>", () => {
	const rules = { pr: "https://github.com/o/r/pull/9", failures: [{ rule: "sql-needs-test", files: ["m/1.sql"], require: ["**/*.test.ts"] }] };
	const d = decideStep({ name: "implement", stage: { to: "handoff" }, state: { thread: [] }, run: ok, result: { next: "handoff", message: "PR opened." }, rules });
	assert.deepEqual([d.next, d.gate, d.stop, d.options], ["wait", "rule:sql-needs-test", false, null]);
	assert.match(d.message, /pull\/9 breaks the repository's rules/);
	assert.match(d.message, /`sql-needs-test`\*\*: `m\/1\.sql` changed/);
	assert.match(d.message, /The stage said:\n\nPR opened\.$/);
	// It's traced as gate:rule:<name>, and asks the requester.
	const settings = { preset: "pipeline", worker: "builder", model: "opus", effort: null, budget_usd: null };
	const run = { text: "", cost: 1, failed: false, started_at: "2026-12-11T10:00:00.000Z", duration_ms: 5 };
	const r = stepRecord({ issue: 1, linear: null, stage: "implement", runUrl: "u", settings, run, next: d.next, gate: d.gate });
	assert.deepEqual([r.result, r.questions], ["gate:rule:sql-needs-test", 1]);
	// The rule wins over an approved route, and a merge wins over the rule.
	assert.equal(decideStep({ name: "spec", stage: gatedSpec, state: asked("@j: approved"), run: ok, result: { next: "implement" }, rules }).gate, "rule:sql-needs-test");
	assert.equal(decideStep({ name: "implement", stage: { to: "handoff" }, state: { thread: [] }, run: ok, result: { next: "handoff" }, rules, merge: { found: { commit: "b", pulls: [] }, branch: "main" } }).gate, "merge");
	// No failure: the route stands.
	assert.equal(decideStep({ name: "implement", stage: { to: "handoff" }, state: { thread: [] }, run: ok, result: { next: "handoff" }, rules: null }).next, "handoff");
});

test("a budget stop is traced as gate:budget, at no cost, and counts as a question", () => {
	const settings = { preset: "pipeline", worker: "builder", model: "opus", effort: null, budget_usd: 5 };
	const run = { text: "", cost: 0, failed: false, started_at: "2026-12-11T10:00:00.000Z", duration_ms: 0 };
	const r = stepRecord({ issue: 1, linear: null, stage: "implement", runUrl: "u", settings, run, next: "wait", gate: "budget" });
	assert.deepEqual([r.result, r.questions, r.cost_usd, r.budget_usd], ["gate:budget", 1, 0, 5]);
});

test("buildPrompt lists the repository's rules, and leaves them out when there are none", () => {
	const blueprint = { rules: [{ name: "sql-needs-test", changed: ["**/*.sql"], require: ["**/*.test.ts"] }, { name: "no-lockfile", changed: ["pnpm-lock.yaml"], require: [] }] };
	const def = { factory: { blueprint }, automation: () => ({ meta: {}, body: "" }), worker: () => ({ meta: {}, body: "" }), prompt: () => "do it" };
	const prompt = buildPrompt(def, "implement", { to: "handoff" }, { issue: 1 });
	assert.match(prompt, /- `sql-needs-test`: a change to `\*\*\/\*\.sql` needs a change to `\*\*\/\*\.test\.ts` in the same pull request\./);
	assert.match(prompt, /- `no-lockfile`: a change to `pnpm-lock\.yaml` is not allowed\./);
	assert.doesNotMatch(buildPrompt({ ...def, factory: {} }, "implement", { to: "handoff" }, { issue: 1 }), /path rules/);
});

test("the pipeline preset gates spec's routes to implement and breakdown, and nothing else", () => {
	const preset = parse(Blueprint, parseYaml(readFileSync(join(import.meta.dirname, "../presets/pipeline.yaml"), "utf8")), "presets/pipeline.yaml");
	const gated = Object.entries(preset.stages ?? {}).flatMap(([name, st]) =>
		routes(st).filter((r) => r.gate).map((r) => `${name}→${r.stage}:${r.gate}`),
	);
	assert.deepEqual(gated, ["spec→implement:approval", "spec→breakdown:approval"]);
	// An unknown gate fails to parse.
	assert.equal(Blueprint.safeParse({ stages: { a: { to: [{ stage: "b", gate: "vibes" }] } } }).success, false);
});

test("buildPrompt tells the worker a route needs approval", () => {
	const def = { factory: {}, automation: () => ({ meta: {}, body: "" }), worker: () => ({ meta: {}, body: "" }), prompt: () => "do it" };
	const prompt = buildPrompt(def, "spec", gatedSpec, { issue: 1 });
	assert.match(prompt, /- `implement`: approved \(The runner takes this route only after the requester's explicit approval\.\)/);
	assert.match(prompt, /- `spec`: feedback\n/);
});

test("every claude run gets --settings with the merge hook, and the hook finds itself", async (t) => {
	assert.equal(claudeArgs("p", "", { model: "opus", effort: null }).includes(HOOK_SETTINGS), true);
	const dir = mkdtempSync(join(tmpdir(), "fake-claude-"));
	const argsFile = join(dir, "args");
	const envFile = join(dir, "env");
	const bin = join(dir, "claude");
	const result = JSON.stringify({ type: "result", result: "done", total_cost_usd: 0, is_error: false });
	writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nprintf '%s\\n' "$FEANOR_HOOKS_DIR" "$FEANOR_DEFAULT_BRANCH" > '${envFile}'\necho '${result}'\n`);
	chmodSync(bin, 0o755);
	const saved = process.env.FACTORY_CLAUDE_BIN;
	process.env.FACTORY_CLAUDE_BIN = bin;
	t.after(() => {
		if (saved === undefined) delete process.env.FACTORY_CLAUDE_BIN;
		else process.env.FACTORY_CLAUDE_BIN = saved;
	});
	const def = { worker: () => ({ meta: {}, body: "" }) };
	await runClaude("the prompt", def, "implement", { preset: "pipeline", worker: "builder", model: "opus", effort: null, budget_usd: null }, "trunk", null, { dir });
	const args = readFileSync(argsFile, "utf8").split("\n");
	const settingsPath = args[args.indexOf("--settings") + 1] ?? "";
	assert.equal(settingsPath, HOOK_SETTINGS);
	assert.deepEqual(readFileSync(envFile, "utf8").split("\n").slice(0, 2), [HOOKS_DIR, "trunk"]);
	// The settings file registers a PreToolUse hook on Bash whose command, run as Claude Code
	// runs it (a shell, with the run's environment), blocks a merge and allows the rest.
	const HookSettings = z.object({
		hooks: z.object({ PreToolUse: z.array(z.object({ matcher: z.string(), hooks: z.array(z.object({ type: z.literal("command"), command: z.string() })) })) }),
	});
	const groups = parse(HookSettings, JSON.parse(readFileSync(settingsPath, "utf8")), "hooks/settings.json").hooks.PreToolUse;
	assert.equal(groups.length, 1);
	assert.equal(groups[0]?.matcher, "Bash");
	const command = groups[0]?.hooks[0]?.command ?? "";
	const call = (c: string) =>
		spawnSync("sh", ["-c", command], {
			input: JSON.stringify({ tool_name: "Bash", cwd: dir, tool_input: { command: c } }),
			encoding: "utf8",
			env: { ...process.env, FEANOR_HOOKS_DIR: HOOKS_DIR, FEANOR_DEFAULT_BRANCH: "trunk" },
		});
	const blocked = call("gh pr merge 1 --squash");
	assert.equal(blocked.status, 2);
	assert.match(blocked.stderr, /Merging is the requester's job/);
	assert.equal(call("git push origin HEAD:trunk").status, 2);
	assert.equal(call("gh api -X PUT repos/o/r/pulls/1/merge").status, 2);
	assert.equal(call("git push origin feature").status, 0);
});
