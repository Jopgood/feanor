import assert from "node:assert/strict";
import { test } from "node:test";
import {
	chooseNext,
	consoleTask,
	isEnabled,
	resolveTask,
	extractResult,
	linearUploads,
	matchesFilter,
	parseFrontmatter,
	readState,
	routes,
	writeState,
} from "./run-stage.mjs";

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
	assert.equal(extractResult(text).next, "implement");
	assert.equal(extractResult("no block"), null);
	assert.equal(extractResult("```json\n{oops\n```"), null);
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

test("trackingIssue finds the GitHub issue a Linear issue links to", async () => {
	const { trackingIssue } = await import("./linear-intake.mjs");
	const a = [
		{ url: "https://example.com" },
		{ url: "https://github.com/acme/app/issues/7" },
	];
	assert.equal(trackingIssue(a, "acme/app"), 7);
	assert.equal(trackingIssue(a, "other/repo"), null);
});

test("newReplies forwards member comments after the pickup, once", async () => {
	const { newReplies } = await import("./linear-intake.mjs");
	const c = (id, at, body, extra = {}) => ({
		id,
		createdAt: `2026-11-27T21:${at}:00Z`,
		body,
		user: { name: "Ada", guest: false },
		reactions: [],
		...extra,
	});
	const comments = [
		c("old", "10", "before pickup"),
		c("p", "20", "Feanor picked this up."),
		c("chat", "20", "nice, thanks"),
		c("f", "21", "**Feanor · spec**\n\nQuestions"),
		c("r1", "22", "Put it in both menus"),
		c("ping", "22", "@factory also check the tests"),
		c("seen", "23", "already sent", { reactions: [{ emoji: "👀" }] }),
		c("named", "23", "seen by name", { reactions: [{ emoji: "eyes" }] }),
		c("guest", "24", "hi", { user: { name: "G", guest: true } }),
		c("bot", "25", "hi", { user: null }),
	];
	const ids = (waiting) => newReplies(comments, waiting).map((x) => x.id);
	// Waiting: answers after the factory's question, never chat from before it.
	assert.deepEqual(ids(true), ["r1", "ping"]);
	// Done or running: only an @factory mention reaches it (and gets a 👀).
	assert.deepEqual(ids(false), ["ping"]);
});

test("linearUploads finds Linear upload links once each", () => {
	const a = "https://uploads.linear.app/abc/def/mock.png";
	const text = `See ![mock](${a}) and [file](${a}), not https://linear.app/x.`;
	assert.deepEqual(linearUploads(text), [a]);
	assert.deepEqual(linearUploads("nothing here"), []);
});

test("state.mjs is shared and run-stage re-exports it", async () => {
	const st = await import("./state.mjs");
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
	assert.equal(consoleTask("console-approve", p).reply, "James (in console): approved");
	assert.equal(consoleTask("console-retry", p).retry, true);
	assert.deepEqual(consoleTask("console-stop", p), { issue: 9, stop: true, actor: "James" });
	// Empty replies, a missing actor and a missing issue are refused.
	assert.equal(consoleTask("console-reply", { ...p, text: "  " }), null);
	assert.equal(consoleTask("console-reply", { ...p, actor: "" }), null);
	assert.equal(consoleTask("console-stop", { actor: "James" }), null);
});

test("resolveTask routes console events and honours enabled: false", () => {
	const def = {
		automation: (n) => ({
			meta: {
				enabled: n !== "linear-issues",
				triggers: [{ filter: { labels: ["factory"], webhook_ids: ["error-monitor"] } }],
			},
			body: "body",
		}),
	};
	const dispatch = (action, client_payload) => ({ action, client_payload });
	assert.equal(
		resolveTask(dispatch("console-stop", { issue: 4, actor: "J" }), "repository_dispatch", def).stop,
		true,
	);
	const linear = { issue: 4, linear: { id: "l", creator: "c", url: "u", identifier: "JOP-1", title: "t", description: "d" } };
	assert.equal(resolveTask(dispatch("linear-issue", linear), "repository_dispatch", def), null);
	const labeled = { action: "labeled", label: { name: "factory" }, issue: { number: 2, user: { login: "a" }, html_url: "u", title: "t" } };
	assert.equal(resolveTask(labeled, "issues", def).issue, 2);
	assert.equal(isEnabled({}), true);
	assert.equal(isEnabled({ enabled: false }), false);
});

test("extractResult keeps code fences inside the message", () => {
	const message = "Run:\n```bash\npnpm dev\n```\nand see ```json\n{}\n``` too.";
	const text = `Done.\n\n\`\`\`json\n${JSON.stringify({ next: "handoff", message }, null, 2)}\n\`\`\``;
	assert.deepEqual(extractResult(text), { next: "handoff", message });
});

test("fetchLinearUploads downloads through the relay, and falls back to LINEAR_API_KEY", async () => {
	const { fetchLinearUploads } = await import("./run-stage.mjs");
	const { mkdtempSync, readFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const url = "https://uploads.linear.app/x/y.png";
	const state = { linear: "L", request: `see ${url}`, thread: [] };
	const base = { RUNNER_TEMP: mkdtempSync(join(tmpdir(), "up-")), ACTIONS_ID_TOKEN_REQUEST_URL: "https://tok.example/", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "r" };
	const calls = [];
	const fetchFn = async (u, init) => {
		calls.push({ u: String(u), init });
		if (String(u).startsWith("https://tok.example")) return Response.json({ value: "jwt" });
		if (String(u).startsWith("https://r.example/runner/attachment"))
			return new Response("relay-bytes", { headers: { "content-type": "image/png" } });
		return new Response("key-bytes", { headers: { "content-type": "image/png" } });
	};
	// Relay only, no API key.
	const env = { ...base, FEANOR_RELAY_URL: "https://r.example" };
	const files = await fetchLinearUploads(state, { env, fetchFn, dry: false });
	assert.equal(files.length, 1);
	assert.equal(readFileSync(files[0].path, "utf8"), "relay-bytes");
	const rc = calls.find((c) => c.u.startsWith("https://r.example/runner/attachment"));
	assert.equal(rc.u, `https://r.example/runner/attachment?url=${encodeURIComponent(url)}`);
	assert.equal(rc.init.headers.Authorization, "Bearer jwt");
	assert.ok(!calls.some((c) => c.u === url));
	// Relay refuses, API key set: falls back.
	calls.length = 0;
	const refuse = async (u, init) =>
		String(u).startsWith("https://r.example/runner/attachment") ? new Response("no", { status: 403 }) : fetchFn(u, init);
	const f2 = await fetchLinearUploads(state, { env: { ...env, LINEAR_API_KEY: "k" }, fetchFn: refuse, dry: false });
	assert.equal(readFileSync(f2[0].path, "utf8"), "key-bytes");
	// Relay refuses, no key: a warning, not a throw.
	const f3 = await fetchLinearUploads(state, { env, fetchFn: refuse, dry: false });
	assert.deepEqual(f3, []);
	// Neither: nothing to do.
	assert.deepEqual(await fetchLinearUploads(state, { env: base, fetchFn, dry: false }), []);
});
