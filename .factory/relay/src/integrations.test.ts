import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { saveWorkspace } from "./integrations/linear/config.ts";
import { dispatchFor } from "./dispatch.ts";
import { FactoryEventPayload } from "../../runner/schemas/factory-event.ts";
import relay from "./index.ts";
import { integrations } from "./integrations/index.ts";
import { console_ } from "./integrations/console.ts";
import { eventOf, github } from "./integrations/github.ts";
import { linear } from "./integrations/linear/index.ts";
import { d1, mockFetch, sentJson, testEnv } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import { systemAccess } from "./data/access.ts";
import type { CallContext, FactoryEvent, Flag, Origin } from "./types/integration.ts";

/** The tests call the handlers as the entry points do, with a system access. */
const SYSTEM = systemAccess("test");

const SRC = dirname(fileURLToPath(import.meta.url));
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const githubApp = { GITHUB_APP_ID: "123", GITHUB_APP_PRIVATE_KEY: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
const flag: Flag = { cause: "request_unanswered", message: "Feanor received this request but didn't answer." };

test("the console and GitHub are always registered, and Linear only when it is set up", () => {
	assert.deepEqual([...integrations({ DB: d1() }).keys()], ["console", "github"]);
	assert.deepEqual([...integrations({ DB: d1(), LINEAR_CLIENT_ID: "c" }).keys()], ["console", "github", "linear"]);
	for (const [name, i] of integrations({ DB: d1(), LINEAR_CLIENT_ID: "c" })) {
		assert.equal(i.name, name);
		// What it says it can do is what it has.
		assert.equal(i.can.steps, i.mirrorSteps !== undefined, name);
		assert.equal(i.can.attachments, i.attachment !== undefined, name);
		assert.equal(i.can.reread, i.reread !== undefined, name);
		assert.equal(i.can.output, i.announce !== undefined, name);
		// The console's tasks start from New task, not a webhook.
		assert.equal(i.can.start, i.webhook !== undefined || name === "console", name);
	}
});

test("a relay without Linear has none of its routes", async () => {
	const env = testEnv({ DB: d1(), LINEAR_AGENT_WEBHOOK_SECRET: "s" });
	assert.equal((await relay.fetch(new Request("https://x/linear-agent", { method: "POST", body: "{}" }), env)).status, 404);
	assert.equal((await relay.fetch(new Request("https://x/install/linear"), env)).status, 404);
	assert.equal((await relay.fetch(new Request("https://x/install/linear/callback"), env)).status, 404);
});

test("describe gives a row's label and link", () => {
	assert.deepEqual(linear.describe({ external_ref: "JOP-121" }), { label: "JOP-121", url: null });
	assert.equal(linear.describe({ external_ref: "not an id" }), null);
	assert.deepEqual(github.describe({ repo: "o/r", issue: 7 }), { label: "o/r#7", url: "https://github.com/o/r/issues/7" });
	assert.equal(github.describe({ repo: "o/r" }), null);
	// A Linear issue's address is a link only when it is one.
	const url = "https://linear.app/x/issue/JOP-9/a-title";
	assert.deepEqual(linear.describe({ url }), { label: "JOP-9", url });
	for (const bad of ["https://evil.example/x/issue/JOP-9/t", "javascript:alert(1)", "https://linear.app.evil.example/x/issue/JOP-9"]) assert.equal(linear.describe({ url: bad }), null, bad);
});

test("Linear's notify posts an error activity on the task's agent session", async (t) => {
	const env: TestEnv = { DB: d1(), TOKEN_ENCRYPTION_KEY: "k" };
	await saveWorkspace(env, "org1", "app-user", { access_token: "lin_tok" });
	const sent: { auth: string | null; body: { variables: { i: { agentSessionId: string; content: { type: string; body: string } } } } }[] = [];
	mockFetch(t, (url, init) => {
		assert.equal(url, "https://api.linear.app/graphql");
		sent.push({ auth: new Headers(init.headers).get("Authorization"), body: sentJson(init) });
		return Response.json({ data: { agentActivityCreate: { success: true } } });
	});
	await linear.notify(env, SYSTEM, { integration: "linear", account: "org1", external_session: "s1" }, flag);
	assert.equal(sent.length, 1);
	assert.equal(sent[0]?.auth, "Bearer lin_tok");
	assert.equal(sent[0]?.body.variables.i.agentSessionId, "s1");
	assert.deepEqual(sent[0]?.body.variables.i.content, { type: "error", body: flag.message });
	// Without a session or a workspace, it throws for the watchdog to log.
	await assert.rejects(linear.notify(env, SYSTEM, { integration: "linear", account: "org1" }, flag), /no Linear agent session/);
	await assert.rejects(linear.notify(env, SYSTEM, { integration: "linear", account: "nope", external_session: "s1" }, flag), /no Linear workspace/);
});

test("GitHub's notify comments on the tracking issue", async (t) => {
	const env: TestEnv = { DB: d1(), ...githubApp };
	env.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	const calls: { url: string; body: { body?: string } }[] = [];
	mockFetch(t, (url, init) => {
		if (url.includes("/access_tokens")) return Response.json({ token: "ghs" }, { status: 201 });
		calls.push({ url, body: sentJson(init) });
		return Response.json({ id: 1 }, { status: 201 });
	});
	await github.notify(env, SYSTEM, { integration: "github", repo: "o/r", issue: 7 }, flag);
	assert.equal(calls[0]?.url, "https://api.github.com/repos/o/r/issues/7/comments");
	assert.match(calls[0]?.body.body ?? "", /didn't answer/);
	await assert.rejects(github.notify(env, SYSTEM, { integration: "github", repo: "o/r" }, flag), /no tracking issue/);
});

const origin: Origin = { integration: "github", repo: "o/r", issue: 7, ref: "7", session: null, thread: null };

test("GitHub's post comments on the tracking issue, with a question's choices", async (t) => {
	const env: TestEnv = { DB: d1(), ...githubApp };
	env.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	const bodies: unknown[] = [];
	mockFetch(t, (url, init) => {
		if (url.includes("/access_tokens")) return Response.json({ token: "ghs" }, { status: 201 });
		assert.equal(url, "https://api.github.com/repos/o/r/issues/7/comments");
		bodies.push(sentJson(init));
		return Response.json({ id: 1 }, { status: 201 });
	});
	const call: CallContext = { env, access: SYSTEM, scope: { ctx: undefined, source: "runner" } };
	await github.post(call, origin, { kind: "result", text: "Done." });
	await github.post(call, origin, { kind: "question", text: "Which?", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }] });
	assert.deepEqual(bodies, [{ body: "Done." }, { body: "Which?\n\n- A\n- B" }]);
	await assert.rejects(github.post(call, { ...origin, issue: null }, { kind: "result", text: "x" }), /no tracking issue/);
	// The console's messages are already in the task's thread.
	await console_.post(call, { ...origin, integration: "console" }, { kind: "result", text: "x" });
	assert.equal(bodies.length, 2);
});

test("GitHub mirrors steps by linking their tracking issues as sub-issues, and creates none", async (t) => {
	const env: TestEnv = { DB: d1(), ...githubApp };
	env.DB.raw.exec("INSERT INTO installations VALUES (9, 'o/r')");
	const calls: { path: string; body: Record<string, unknown> }[] = [];
	let refuse = false;
	mockFetch(t, (url, init) => {
		if (url.includes("/access_tokens")) return Response.json({ token: "ghs" }, { status: 201 });
		calls.push({ path: `${init.method ?? "GET"} ${new URL(url).pathname}`, body: sentJson(init) });
		if (refuse) return Response.json({ message: "no" }, { status: 422 });
		return Response.json({ id: 9012, number: 12, html_url: "https://github.com/o/r/issues/12" });
	});
	const call: CallContext = { env, access: SYSTEM, scope: { ctx: undefined, source: "runner" } };
	const url = (n: number) => `https://github.com/o/r/issues/${n}`;
	const steps = [
		{ title: "Linked", issue: { id: 9010, number: 10, url: url(10) }, ref: "10" },
		{ title: "First", issue: { id: 9011, number: 11, url: url(11) } },
		{ title: "Second", issue: { number: 12, url: url(12) } },
	];
	const made: string[] = [];
	assert.deepEqual(await github.mirrorSteps?.(call, origin, steps, async (s) => void made.push(s.ref)), [
		{ step: 2, title: "First", ref: "11", identifier: "#11", url: url(11) },
		{ step: 3, title: "Second", ref: "12", identifier: "#12", url: url(12) },
	]);
	assert.deepEqual(made, ["11", "12"]);
	// An ID the relay no longer has is read from the issue.
	assert.deepEqual(calls.map((c) => c.path), ["POST /repos/o/r/issues/7/sub_issues", "GET /repos/o/r/issues/12", "POST /repos/o/r/issues/7/sub_issues"]);
	assert.deepEqual(calls.filter((c) => c.path.endsWith("sub_issues")).map((c) => c.body), [{ sub_issue_id: 9011 }, { sub_issue_id: 9012 }]);
	refuse = true;
	await assert.rejects(async () => github.mirrorSteps?.(call, origin, steps), /github request failed/);
});

const hookIssue = { number: 7, html_url: "https://github.com/o/r/issues/7", title: "T", body: "B", user: { login: "ada" } };
const hookComment = (over: Record<string, unknown> = {}) => ({ action: "created", issue: hookIssue, repository: { full_name: "O/R" }, comment: { user: { login: "bob", type: "User" }, author_association: "MEMBER", body: "@factory go", ...over } });

test("a labeled issue and a trusted comment become factory events; nothing else does", () => {
	const labeled = { action: "labeled", label: { name: "factory" }, issue: hookIssue, repository: { full_name: "O/R" } };
	assert.deepEqual(eventOf("issues", labeled), {
		kind: "requested", origin, via: null, author: "ada", text: "", attachments: [],
		item: { label: "#7", url: "https://github.com/o/r/issues/7", title: "T", description: "B", author: "ada" },
	});
	assert.equal(eventOf("issues", { ...labeled, label: { name: "bug" } }), null);
	assert.equal(eventOf("issues", { ...labeled, action: "opened" }), null);
	const asked = eventOf("issue_comment", hookComment());
	assert.deepEqual([asked?.kind, asked?.author, asked?.text], ["requested", "bob", "@factory go"]);
	assert.equal(eventOf("issue_comment", hookComment({ body: "yes" }))?.kind, "replied");
	assert.equal(eventOf("issue_comment", hookComment({ user: { login: "b", type: "Bot" } })), null);
	assert.equal(eventOf("issue_comment", hookComment({ author_association: "NONE" })), null);
	assert.equal(eventOf("push", {}), null);
});

test("GitHub's webhook checks the signature, and the App's /github route never starts a task from an issue", async (t) => {
	const env = testEnv({ DB: d1(), GITHUB_WEBHOOK_SECRET: "hook", ...githubApp });
	const body = JSON.stringify({ ...hookComment(), installation: { id: 9 } });
	const request = (secret: string) =>
		new Request("https://x/github", { method: "POST", body, headers: { "x-github-event": "issue_comment", "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` } });
	const emitted: FactoryEvent[] = [];
	const hook = (secret: string) => github.webhook?.({ request: request(secret), env, access: SYSTEM, body, ctx: undefined }, async (e) => void emitted.push(e));
	assert.equal((await hook("wrong"))?.status, 401);
	assert.equal(emitted.length, 0);
	assert.equal((await hook("hook"))?.status, 202);
	assert.equal(emitted.length, 1);
	// The caller workflow's own triggers start it: a dispatch from here would start it twice.
	const calls = mockFetch(t, () => Response.json({}));
	assert.equal(await (await relay.fetch(request("hook"), env)).text(), "ignored");
	assert.equal(calls.mock.callCount(), 0);
});

test("every integration's event is one factory-event dispatch, within what GitHub and the caller workflow take", () => {
	const env: TestEnv = { DB: d1(), LINEAR_CLIENT_ID: "c" };
	const event: FactoryEvent = {
		kind: "requested",
		origin: { integration: "linear", repo: "o/r", issue: 7, ref: "uuid", session: "s1", thread: null },
		via: null,
		author: "Ann", text: "hi", attachments: ["https://uploads.linear.app/a"],
		item: { label: "JOP-1", url: "u", title: "T", description: "D", author: "Cy" },
	};
	const { event_type, client_payload } = dispatchFor(env, event);
	assert.equal(event_type, "factory-event");
	assert.deepEqual(client_payload, {
		issue: 7,
		kind: "requested",
		origin: { integration: "linear", displayName: "Linear", can: { converse: true, reread: true, steps: true }, issue: 7, ref: "uuid", session: "s1", thread: null },
		via: null,
		author: "Ann", text: "hi", attachments: ["https://uploads.linear.app/a"],
		item: { label: "JOP-1", url: "u", title: "T", description: "D", author: "Cy" },
	});
	assert.ok(Object.keys(client_payload).length <= 10, "GitHub's limit on top-level keys");
	assert.ok(FactoryEventPayload.safeParse(client_payload).success, "what the runner parses");
	// A stop's run is named after no issue, so it is never taken for one of the task's.
	const stop = dispatchFor(env, { ...event, kind: "stop", item: null }).client_payload;
	assert.ok(!("issue" in stop) && stop.origin.issue === 7);
	assert.ok(FactoryEventPayload.safeParse(stop).success);
	// An integration that is no longer set up can do nothing, so the runner stays on the tracking issue.
	assert.deepEqual(dispatchFor({ DB: d1() }, event).client_payload.origin.can, { converse: false, reread: false, steps: false });
	assert.equal(dispatchFor(env, { ...event, attachments: Array.from({ length: 80 }, (_, i) => `u${i}`) }).client_payload.attachments.length, 50);
	assert.throws(() => dispatchFor(env, { ...event, origin: { ...event.origin, issue: null } }), /no tracking issue/);
});

// ---------- the import boundary (specs/integrations.md, The contract) ----------

/** The relay's own files a file imports, by relative path from src/. */
function importsOf(file: string): string[] {
	const src = readFileSync(join(SRC, file), "utf8");
	return [...src.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+"(\.[^"]+)"/gm)].map((m) => relative(SRC, resolve(join(SRC, dirname(file)), m[1] ?? "")));
}

/** Every non-test file under src/, by path from it. */
const sources = (dir = SRC): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
		const path = join(dir, d.name);
		if (d.isDirectory()) return sources(path);
		return d.name.endsWith(".ts") && !d.name.endsWith(".test.ts") ? [relative(SRC, path)] : [];
	});

const REGISTRY = "integrations/index.ts";
/**
 * The integration a file belongs to, or null for core: everything in `integrations/<name>/` or
 * `integrations/<name>.ts`, and a schema or type file named after a connected one (`schemas/linear.ts`).
 * GitHub's repository, Actions and App code is core, so its files outside `integrations/` are too.
 */
function ownerOf(file: string): string | null {
	const inside = /^integrations\/([^/.]+)(\/|\.ts$)/.exec(file)?.[1];
	if (inside && file !== REGISTRY) return inside;
	return /(^|\/)[^/]*linear[^/]*$/.test(file) ? "linear" : null;
}
/** Whether `file` may import `dep`: an integration's modules are its own, and the registry imports only their entry. */
const allowed = (file: string, dep: string): boolean => {
	const owner = ownerOf(dep);
	if (owner === null || owner === ownerOf(file)) return true;
	return file === REGISTRY && [`integrations/${owner}/index.ts`, `integrations/${owner}.ts`].includes(dep);
};

test("no file outside an integration's folder imports its modules, except the registry", () => {
	const files = sources();
	assert.ok(files.includes("runner.ts") && files.includes("integrations/linear/agent.ts"));
	const bad = files.flatMap((f) => importsOf(f).filter((dep) => !allowed(f, dep)).map((dep) => `${f} → ${dep}`));
	assert.deepEqual(bad, []);
	// The check itself catches such an import, in either direction.
	assert.ok(!allowed("runner.ts", "integrations/linear/client.ts"));
	assert.ok(!allowed("runner.ts", "integrations/linear/index.ts"));
	assert.ok(!allowed("projects.ts", "schemas/linear.ts"));
	assert.ok(!allowed("integrations/github.ts", "integrations/linear/config.ts"));
	assert.ok(!allowed(REGISTRY, "integrations/linear/agent.ts"));
	assert.ok(allowed(REGISTRY, "integrations/linear/index.ts") && allowed("integrations/linear/post.ts", "schemas/linear.ts"));
	assert.ok(importsOf("integrations/linear/agent.ts").includes("integrations/linear/client.ts"));
});
