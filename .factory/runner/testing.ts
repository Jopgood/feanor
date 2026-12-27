// Fakes the runner's tests share. Only tests import this file; the runner doesn't.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { TestContext } from "node:test";
import * as z from "zod";
import type { OriginItem, TaskActivityRow } from "./schemas/relay.ts";
import type { TaskState } from "./schemas/state.ts";
import { writeState } from "./state.ts";

/**
 * Runs run-stage.ts on one dispatch, on the `bare` preset, against a stub relay, `gh` and `claude`.
 * `state` is the task's saved state, or its comment's body as an older runner wrote it, and `rows` its
 * activity (read with `status`). Returns the prompts `claude` got, the relay's activity reads, what was
 * posted to the relay by route, the comments on the issue, the states saved and the run's log.
 * `github` answers `gh api` by path, without the query; `outputs` is what `claude` gives; and `relay` answers
 * the routes it knows instead of the stub, null for the others.
 */
export async function runStage(t: TestContext, { action, payload, state, rows = [], status = 200, item, github = {}, outputs = {}, env = {}, relay }: { action: string; payload: unknown; state: TaskState | string | null; rows?: TaskActivityRow[]; status?: number; item?: OriginItem; github?: Record<string, unknown>; outputs?: Record<string, unknown>; env?: Record<string, string>; relay?: (method: string, path: string, body: string) => Promise<Response | null> }) {
	const dir = mkdtempSync(join(tmpdir(), "run-stage-"));
	const reads: string[] = [];
	const posts: { url: string; body: Record<string, unknown> }[] = [];
	const items: string[] = [];
	const server = createServer((req, res) => {
		const url = req.url ?? "";
		const send = (code: number, body: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
		if (url.startsWith("/oidc")) return send(200, { value: "jwt" });
		if (req.method === "GET" && url.startsWith("/runner/activity")) {
			reads.push(url);
			return send(status, { data: rows });
		}
		if (url.startsWith("/runner/steps")) return send(200, { steps: [] });
		if (url.startsWith("/runner/issue")) {
			items.push(url);
			return item ? send(200, item) : send(502, {});
		}
		if (req.method === "POST") {
			let text = "";
			req.on("data", (d) => (text += String(d)));
			// The runner's own JSON bodies; the transcript is a PUT.
			req.on("end", () => posts.push({ url, body: JSON.parse(text || "{}") as Record<string, unknown> }));
			if (relay) {
				req.on("end", () => void relay("POST", url, text).then(async (r) => (r ? res.writeHead(r.status).end(await r.text()) : send(url === "/runner/token" ? 500 : 200, {}))));
				return;
			}
		}
		if (req.method === "GET" && relay) return void relay("GET", url, "").then(async (r) => (r ? res.writeHead(r.status).end(await r.text()) : send(404, {})));
		// No App token: the runner keeps the one it has, and leaves git's config alone.
		return send(url === "/runner/token" ? 500 : 200, {});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	t.after(() => server.close());
	const { port } = server.address() as AddressInfo; // listening on TCP, so never a pipe's string or null

	const bin = join(dir, "bin");
	mkdirSync(join(dir, ".factory"), { recursive: true });
	mkdirSync(bin);
	writeFileSync(join(dir, ".factory", "factory.yaml"), "name: T\nblueprint:\n  preset: bare\n");
	const script = (name: string, body: string) => {
		writeFileSync(join(bin, name), `#!${process.execPath}\n${body}`);
		chmodSync(join(bin, name), 0o755);
	};
	const comments = state ? [{ id: 1, body: typeof state === "string" ? state : writeState(state) }] : [];
	const written = join(dir, "written.jsonl");
	script("gh", `const a = process.argv.slice(2);
const save = (kind) => require("node:fs").appendFileSync(${JSON.stringify(written)}, JSON.stringify({ kind, body: require("node:fs").readFileSync(0, "utf8") }) + "\\n");
const github = ${JSON.stringify(github)}, path = (a.find((x) => x.startsWith("repos/")) || "").split("?")[0];
if (path in github && !a.includes("POST")) console.log(JSON.stringify(a.includes("--paginate") ? [github[path]] : github[path]));
else if (a.includes("--paginate")) console.log(${JSON.stringify(JSON.stringify([comments]))});
else if (a.includes("PATCH") || a.includes("POST")) { save("state"); console.log('{"id":1}'); }
else if (a[0] === "issue") { save("comment"); console.log(""); }
else process.exit(1);`);
	const reply = "Done.\n```json\n" + JSON.stringify({ outputs, next: "end", message: "ok" }) + "\n```";
	const prompts = join(dir, "prompts.jsonl");
	script("claude", `require("node:fs").appendFileSync(${JSON.stringify(prompts)}, JSON.stringify(process.argv[process.argv.indexOf("-p") + 1]) + "\\n");
console.log(${JSON.stringify(JSON.stringify({ type: "result", result: reply, total_cost_usd: 0.01 }))});`);
	const eventPath = join(dir, "event.json");
	writeFileSync(eventPath, JSON.stringify({ action, client_payload: payload }));

	const child = spawn(process.execPath, [join(import.meta.dirname, "run-stage.ts")], {
		cwd: dir,
		env: {
			PATH: `${bin}${delimiter}${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
			HOME: dir,
			GITHUB_WORKSPACE: dir,
			GITHUB_REPOSITORY: "o/r",
			GITHUB_EVENT_NAME: "repository_dispatch",
			GITHUB_EVENT_PATH: eventPath,
			FACTORY_CLAUDE_BIN: join(bin, "claude"),
			FEANOR_RELAY_URL: `http://127.0.0.1:${port}`,
			ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${port}/oidc`,
			ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req",
			...env,
		},
	});
	let log = "";
	child.stdout.on("data", (d) => (log += String(d)));
	child.stderr.on("data", (d) => (log += String(d)));
	const code = await new Promise<number | null>((r) => child.on("close", r));
	const lines = (file: string): unknown[] => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
	const wrote = z.array(z.object({ kind: z.string(), body: z.string() })).parse(lines(written));
	const states = wrote.filter((w) => w.kind === "state").map((w) => z.object({ body: z.string() }).parse(JSON.parse(w.body)).body);
	return { code, log, reads, items, posts, prompts: lines(prompts).map(String), states, comments: wrote.filter((w) => w.kind === "comment").map((w) => w.body) };
}
