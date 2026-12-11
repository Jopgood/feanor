import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	agentSessionFor,
	chooseNext,
	consoleTask,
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
import type { GitHubEvent } from "./schemas/github.ts";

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
	assert.equal(consoleTask("console-retry", p)?.retry, true);
	assert.deepEqual(consoleTask("console-stop", p), { issue: 9, stop: true, actor: "James" });
	// Empty replies, a missing actor and a missing issue are refused.
	assert.equal(consoleTask("console-reply", { ...p, text: "  " }), null);
	assert.equal(consoleTask("console-reply", { ...p, actor: "" }), null);
	assert.equal(consoleTask("console-stop", { actor: "James" }), null);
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
