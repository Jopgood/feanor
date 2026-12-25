// The Add a project fixtures (specs/add-a-project.md): installations, repositories in every state
// the flow shows, a Linear workspace, and a fake GitHub and Linear behind the relay's real
// `/api/projects/*` routes. Opening, merging and sealing change this in-memory world, so a new
// repository can be walked through every step.
//
//   Jopgood/feanor, Jopgood/marky   connected and set up (marky in the other Linear workspace too)
//   Jopgood/notes                   new: nothing done yet
//   Jopgood/website                 already has `.factory/factory.yaml`, so the PR adds only the caller
//   Jopgood/archive                 no admin: shown disabled
//   acme/api                        half done: connected, its setup PR blocked by a required check, and
//                                   an installation without the Secrets permission
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import sodium from "libsodium-wrappers";
import { encrypt } from "../../.factory/relay/src/crypto.ts";
import { systemAccess } from "../../.factory/relay/src/data/access.ts";
import { putConnection, saveRoute } from "../../.factory/relay/src/data/connections.ts";
import { addInstallations } from "../../.factory/relay/src/data/installations.ts";
import { addIntegration } from "../../.factory/relay/src/integrations/index.ts";
import type { FakeD1 } from "../../.factory/relay/src/testing.ts";
import type { Integration } from "../../.factory/relay/src/types/integration.ts";
import type { FixtureInstallation, FixtureProject, ProjectBody } from "./types/fixtures.ts";

export const ORG = "org-jopgood";
const OTHER_ORG = "org-elsewhere";
const CALLER = ".github/workflows/factory.yml";
const FACTORY = ".factory/factory.yaml";
const template = (name: string) => readFileSync(new URL(`../../.factory/templates/${name}`, import.meta.url), "utf8");
const TEMPLATES: Record<string, string> = {
	".factory/templates/factory-caller.yml": template("factory-caller.yml"),
	".factory/templates/factory.yaml": template("factory.yaml"),
};
const SET_UP = { [CALLER]: template("factory-caller.yml"), [FACTORY]: template("factory.yaml") };

/** The App's own key, so the relay's `appJwt` signs as it does in production. */
export const appPrivateKey = (): string => generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const ALL_PERMISSIONS = { contents: "write", pull_requests: "write", issues: "write", workflows: "write", actions: "write", metadata: "read" };
const EVENTS = ["pull_request_review"];
const INSTALLATIONS: FixtureInstallation[] = [
	{ id: 101, account: { login: "Jopgood", type: "User" }, permissions: { ...ALL_PERMISSIONS, secrets: "write" }, events: EVENTS },
	{ id: 202, account: { login: "acme", type: "Organization" }, permissions: ALL_PERMISSIONS, events: EVENTS },
];

const project = (repo: string, installation: number, more: Partial<FixtureProject> = {}): FixtureProject => ({
	repo, installation, admin: true, files: {}, pr: null, requiredChecks: [], secrets: new Set(), ...more,
});
const PROJECTS: FixtureProject[] = [
	project("Jopgood/feanor", 101, { files: { ...SET_UP }, secrets: new Set(["CLAUDE_CODE_OAUTH_TOKEN"]) }),
	project("Jopgood/marky", 101, { files: { ...SET_UP }, secrets: new Set(["ANTHROPIC_API_KEY"]) }),
	project("Jopgood/notes", 101),
	project("Jopgood/website", 101, {
		files: { [FACTORY]: "# website's own blueprint, written by hand\nname: website\nrepositories:\n  - owner: Jopgood\n    name: website\nstart: triage\n" },
	}),
	project("Jopgood/archive", 101, { admin: false }),
	project("acme/api", 202, {
		requiredChecks: ["ci / test"],
		pr: { number: 4, branch: "feanor/setup-m1x2y3", title: "Add the Feanor factory", files: { ...SET_UP }, mergeable_state: "blocked" },
	}),
];
const byRepo = (repo: string) => PROJECTS.find((p) => p.repo.toLowerCase() === repo.toLowerCase());

/** Whether `repo` is a fixture project, for the task views of a repository linked through the flow. */
export const isProject = (repo: string): boolean => byRepo(repo) !== undefined;

/** An integration that can only be told events, as Slack will be: none of the relay's own can yet. */
const CHAT = "chat";
const channel = (id: string) => ({ id, name: `#${id}`, children: [] });
const chat: Integration = {
	name: CHAT,
	displayName: "Chat (example)",
	can: { start: false, converse: false, output: true, steps: false, attachments: false, reread: false },
	scopes: async () => ["builds", "general", "product"].map(channel),
	scopeNames: { scope: "Channel", child: "Thread", whole: "The whole channel" },
	accountName: async () => "Jopgood",
	post: async () => {},
	announce: async (_env, _connection, scope, event) => console.log(`fixtures: told #${scope}: ${event.text}`),
	describe: () => null,
	notify: async () => {},
};
addIntegration(chat);

/** Installations, Linear connections and their routes. FIXTURES_NO_REPOS links nothing. */
export async function seedProjects(db: FakeD1, key: string, linkRepos: boolean): Promise<void> {
	const access = systemAccess("fixtures");
	for (const p of PROJECTS) await addInstallations(access, db, p.installation, [p.repo.toLowerCase()]);
	const linear = (account: string) => ({ integration: "linear", account });
	for (const [org, token] of [[ORG, "fixture-linear"], [OTHER_ORG, "fixture-linear-2"]] as const)
		await putConnection(db, { ...linear(org), secretEnc: await encrypt(key, token), refreshEnc: null, botUserId: null, expiresAt: null });
	await putConnection(db, { integration: CHAT, account: ORG, secretEnc: await encrypt(key, "fixture-chat"), refreshEnc: null, botUserId: null, expiresAt: null });
	if (!linkRepos) return;
	await saveRoute(access, db, { integration: CHAT, account: ORG }, "builds", "Jopgood/feanor", { input: false, outputEvents: ["pull_request_ready", "task_failed"], console: "http://localhost:5173" });
	await saveRoute(access, db, linear(ORG), "team-eng", "Jopgood/feanor");
	await saveRoute(access, db, linear(ORG), "team-eng/project-editor", "Jopgood/marky");
	await saveRoute(access, db, linear(OTHER_ORG), "team-x", "Jopgood/marky");
	await saveRoute(access, db, linear(ORG), "team-api", "acme/api");
}

// ---------- Linear ----------

const TEAMS = [
	{ id: "team-eng", name: "Engineering", key: "ENG", projects: { nodes: [{ id: "project-editor", name: "Editor" }, { id: "project-notes", name: "Notes app" }] } },
	{ id: "team-api", name: "API", key: "API", projects: { nodes: [] } },
	{ id: "team-web", name: "Website", key: "WEB", projects: { nodes: [{ id: "project-launch", name: "Launch" }] } },
];

/** Linear's GraphQL API: the workspace, its teams, and a yes to every post. */
export function linear(query: string): Response {
	if (query.includes("teams")) return Response.json({ data: { teams: { nodes: TEAMS } } });
	if (query.includes("organization")) return Response.json({ data: { organization: { id: ORG, name: "Jopgood" } } });
	console.log(`fixtures: posted to Linear: ${query.slice(0, 400)}`);
	return Response.json({ data: { agentActivityCreate: { success: true }, commentCreate: { success: true } } });
}

// ---------- GitHub ----------

await sodium.ready;
const SECRET_KEY = sodium.crypto_box_keypair();
const KEY_ID = "fixture-key-1";

const json = (data: unknown, status = 200) => new Response(data === "" ? null : JSON.stringify(data), { status });
const raw = (text: string | undefined) => (text === undefined ? json({ message: "Not Found" }, 404) : new Response(text));
const pending = new Map<string, Record<string, string>>(); // a new tree's sha → its files

/** GitHub as the Add a project routes call it, or null for a path the task views' fake answers. */
export function projectsGitHub(url: string, init: RequestInit, body: ProjectBody | null): Response | null {
	const u = new URL(url);
	const path = u.pathname;
	const method = init.method ?? "GET";
	let m: RegExpExecArray | null;

	if (path === "/user/installations") return json({ installations: INSTALLATIONS.map((i) => ({ id: i.id, account: i.account })) });
	if ((m = /^\/user\/installations\/(\d+)\/repositories$/.exec(path)))
		return json({
			repositories: PROJECTS.filter((p) => p.installation === Number(m?.[1])).map((p) => ({ full_name: p.repo, permissions: { admin: p.admin, push: p.admin, pull: true } })),
		});
	if ((m = /^\/app\/installations\/(\d+)$/.exec(path))) {
		const i = INSTALLATIONS.find((x) => x.id === Number(m?.[1]));
		return i ? json(i) : json({ message: "Not Found" }, 404);
	}

	if (/^\/app\/installations\/\d+\/access_tokens$/.test(path)) return json({ token: "fixture" }, 201);

	// The template, read from this checkout.
	if (path === "/repos/Jopgood/feanor/git/trees/main")
		return json({ tree: Object.keys(TEMPLATES).map((p) => ({ path: p, type: "blob", sha: `tpl:${p}` })) });
	if ((m = /^\/repos\/Jopgood\/feanor\/git\/blobs\/tpl:(.+)$/.exec(path)))
		return json({ content: Buffer.from(TEMPLATES[decodeURIComponent(m[1] ?? "")] ?? "").toString("base64") });

	m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);
	const p = m ? byRepo(m[1] ?? "") : undefined;
	if (!p) return null;
	const rest = m?.[2] ?? "";

	// The user's access check and the installation's read of the settings, in one answer.
	if (rest === "") return json({ default_branch: "main", allow_squash_merge: true, permissions: { admin: p.admin, push: p.admin, pull: true } });
	if (rest === "/git/ref/heads/main") return json({ object: { sha: "head" } });
	if (rest === "/git/commits/head") return json({ tree: { sha: "base" } });
	if (rest === "/git/trees/base") return json({ tree: Object.keys(p.files).map((f) => ({ path: f, type: "blob", sha: f })) });
	if (rest === "/git/trees" && method === "POST") {
		const sha = `tree-${pending.size + 1}`;
		pending.set(sha, Object.fromEntries((body?.tree ?? []).map((e) => [e.path, e.content])));
		return json({ sha });
	}
	if (rest === "/git/commits" && method === "POST") return json({ sha: `commit-${pending.size}` });
	if (rest === "/git/refs" && method === "POST") return json({}, 201);
	if (rest === "/pulls" && method === "POST") {
		const number = 7 + PROJECTS.indexOf(p);
		p.pr = { number, branch: body?.head ?? "feanor/setup-x", title: body?.title ?? "", files: pending.get(`tree-${pending.size}`) ?? {}, mergeable_state: p.requiredChecks.length ? "blocked" : "clean" };
		return json({ number, html_url: `https://github.com/${p.repo}/pull/${number}` }, 201);
	}
	if (rest === "/pulls" && method === "GET")
		return json(p.pr ? [{ number: p.pr.number, title: p.pr.title, html_url: `https://github.com/${p.repo}/pull/${p.pr.number}`, head: { ref: p.pr.branch } }] : []);
	const pr = p.pr;
	if ((m = /^\/pulls\/(\d+)(\/files|\/merge)?$/.exec(rest))) {
		// Not its setup pull request: the task views' fake has the tasks' own, and a 404 for the rest.
		if (!pr || pr.number !== Number(m[1])) return null;
		if (m[2] === "/files") return json(Object.keys(pr.files).map((f) => ({ filename: f, status: "added" })));
		if (m[2] === "/merge") {
			if (pr.mergeable_state !== "clean") return json({ message: "Required status check \"ci / test\" is expected." }, 405);
			Object.assign(p.files, pr.files);
			p.pr = null;
			return json({ merged: true, sha: "merged" });
		}
		return json({ number: pr.number, title: pr.title, html_url: `https://github.com/${p.repo}/pull/${pr.number}`, state: "open", merged: false, draft: false, mergeable_state: pr.mergeable_state, head: { ref: pr.branch, sha: "setup-head" } });
	}
	if (rest === "/rules/branches/main")
		return json(p.requiredChecks.length ? [{ type: "required_status_checks", parameters: { required_status_checks: p.requiredChecks.map((c) => ({ context: c })) } }] : []);
	if ((m = /^\/contents\/(.+)$/.exec(rest))) {
		const file = decodeURIComponent(m[1] ?? "");
		const ref = u.searchParams.get("ref");
		if (ref === "setup-head") return raw(pr?.files[file]);
		// The task views' `.factory/` reads go to the fixture's files: the repository's (no ref) and
		// Feanor's defaults, which the console reads from Jopgood/feanor at a ref.
		const defaults = p.repo === "Jopgood/feanor" && file.startsWith(".factory/") && p.files[file] === undefined;
		if (ref && !defaults) return raw(p.files[file]);
		return null;
	}
	const install = INSTALLATIONS.find((i) => i.id === p.installation);
	const secrets = install?.permissions.secrets;
	if (rest.startsWith("/actions/secrets") && !secrets) return json({ message: "Resource not accessible by integration" }, 403);
	if (rest === "/actions/secrets") return json({ total_count: p.secrets.size, secrets: [...p.secrets].map((name) => ({ name })) });
	if (rest === "/actions/secrets/public-key") return json({ key_id: KEY_ID, key: sodium.to_base64(SECRET_KEY.publicKey, sodium.base64_variants.ORIGINAL) });
	if ((m = /^\/actions\/secrets\/([A-Z_]+)$/.exec(rest)) && method === "PUT") {
		if (secrets !== "write") return json({ message: "Resource not accessible by integration" }, 403);
		// What GitHub would do: open nothing, but the fixture proves the value was sealed to its key.
		const fields = Object.keys(body ?? {}).sort().join(",");
		if (fields !== "encrypted_value,key_id" || body?.key_id !== KEY_ID || !body.encrypted_value)
			return json({ message: `Fixture: GitHub got ${fields}, not a sealed value for ${KEY_ID}.` }, 422);
		try {
			sodium.crypto_box_seal_open(sodium.from_base64(body.encrypted_value, sodium.base64_variants.ORIGINAL), SECRET_KEY.publicKey, SECRET_KEY.privateKey);
		} catch {
			return json({ message: "Fixture: the value isn't sealed to the repository's key." }, 422);
		}
		p.secrets.add(m[1] ?? "");
		console.log(`fixtures: ${p.repo} secret ${m[1]} set from a sealed box`);
		return json("", 201);
	}
	return null;
}

const SECRET_FIELDS = ["encrypted_value", "key_id", "name"];

/**
 * The fixtures' own check on the secret route, before the relay sees the request: the browser
 * sends `name`, `encrypted_value` and `key_id`, and nothing else. Returns the problem, or null.
 */
export function secretBodyProblem(text: string): string | null {
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return "the secret route got a body that isn't JSON";
	}
	if (typeof body !== "object" || body === null || Array.isArray(body)) return "the secret route got a body that isn't an object";
	const extra = Object.keys(body).filter((k) => !SECRET_FIELDS.includes(k));
	return extra.length ? `the secret route got fields other than name, encrypted_value and key_id: ${extra.join(", ")}` : null;
}
