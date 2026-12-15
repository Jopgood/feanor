import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { saveWorkspace } from "./config.ts";
import { integrations } from "./integrations/index.ts";
import { github } from "./integrations/github.ts";
import { linear } from "./integrations/linear.ts";
import { d1, mockFetch, sentJson } from "./testing.ts";
import type { TestEnv } from "./testing.ts";
import { systemAccess } from "./data/access.ts";
import type { Flag } from "./types/integration.ts";

/** The tests call the handlers as the entry points do, with a system access. */
const SYSTEM = systemAccess("test");

const SRC = dirname(fileURLToPath(import.meta.url));
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const githubApp = { GITHUB_APP_ID: "123", GITHUB_APP_PRIVATE_KEY: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
const flag: Flag = { cause: "request_unanswered", message: "Feanor received this request but didn't answer." };

test("the registry has only the integrations that are set up", () => {
	assert.deepEqual([...integrations({ DB: d1() }).keys()], []);
	assert.deepEqual([...integrations({ DB: d1(), LINEAR_CLIENT_ID: "c" }).keys()], ["linear"]);
	assert.deepEqual([...integrations({ DB: d1(), ...githubApp }).keys()], ["github"]);
	assert.deepEqual([...integrations({ DB: d1(), LINEAR_CLIENT_ID: "c", ...githubApp }).keys()].sort(), ["github", "linear"]);
	// Half a GitHub App isn't set up.
	assert.deepEqual([...integrations({ DB: d1(), GITHUB_APP_ID: "123" }).keys()], []);
});

test("describe gives a row's label and link", () => {
	assert.deepEqual(linear.describe({ external_ref: "JOP-121" }), { label: "JOP-121", url: null });
	assert.equal(linear.describe({ external_ref: "not an id" }), null);
	assert.deepEqual(github.describe({ repo: "o/r", issue: 7 }), { label: "o/r#7", url: "https://github.com/o/r/issues/7" });
	assert.equal(github.describe({ repo: "o/r" }), null);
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

// ---------- the import boundary (specs/observability.md, Integrations) ----------

/** The relay's own files a file imports, by relative path from src/. */
function importsOf(file: string): string[] {
	const src = readFileSync(join(SRC, file), "utf8");
	return [...src.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+"(\.[^"]+)"/gm)].map((m) => relative(SRC, resolve(join(SRC, dirname(file)), m[1] ?? "")));
}

/** A Linear or GitHub module: its name says so, it holds their credentials (config.ts), or it is an integration's own. */
const isIntegrationModule = (file: string): boolean =>
	/(^|\/)[^/]*(linear|github)[^/]*$/i.test(file) || file === "config.ts" || (file.startsWith("integrations/") && file !== "integrations/index.ts");

/** Every relay file `file` reaches through its imports, stopping at the registry, which is the seam. */
function reachable(file: string): Set<string> {
	const seen = new Set<string>();
	const walk = (f: string) => {
		for (const dep of importsOf(f)) {
			if (dep.startsWith("..") || seen.has(dep)) continue; // the runner's shared files are outside src/
			seen.add(dep);
			if (dep !== "integrations/index.ts") walk(dep);
		}
	};
	walk(file);
	return seen;
}

test("log.ts, the watchdog and /api/activity import no Linear or GitHub module, only the registry", () => {
	for (const core of ["log.ts", "watchdog.ts", "activity-api.ts", "activity-query.ts", "activity-manifest.ts"]) {
		const bad = [...reachable(core)].filter(isIntegrationModule);
		assert.deepEqual(bad, [], `${core} reaches ${bad.join(", ")}`);
	}
	assert.ok(reachable("watchdog.ts").has("integrations/index.ts"), "the watchdog uses the registry");
	// The check itself sees such an import.
	assert.ok([...reachable("runner.ts")].some(isIntegrationModule));
	assert.ok(isIntegrationModule("integrations/linear.ts") && isIntegrationModule("github-app.ts") && !isIntegrationModule("integrations/index.ts"));
});
