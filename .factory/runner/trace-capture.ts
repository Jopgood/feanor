// Captures one stage run as it happens (specs/run-traces.md, Capture). Each trace has three files in
// the trace folder, `$RUNNER_TEMP/feanor-traces`: a header, `claude`'s output and its `api_request`
// events. They are written as they arrive, so a stage that is cut off leaves them for the workflow's
// `Upload unfinished traces` step. They are unredacted and never leave the job: trace-upload.ts
// redacts them.
import { appendFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type * as z from "zod";
import { parse } from "./schemas/parse.ts";
import { OtlpLogs, type OtlpValue } from "./schemas/telemetry.ts";
import type { ApiRequest, TraceHeader } from "./schemas/trace.ts";
import type { Env, Log } from "./types/io.ts";
import type { Telemetry, TraceFiles } from "./types/trace.ts";

/** Where the job's traces are captured, or null outside a job that keeps artifacts. */
function jobTraceDir(env: Env): string | null {
	return env.RUNNER_TEMP && env.FACTORY_ARTIFACTS ? join(env.RUNNER_TEMP, "feanor-traces") : null;
}

/**
 * The trace folder. Without `FACTORY_ARTIFACTS` it is a new temporary one: `claude` doesn't get that
 * variable, so a worker that runs this runner, or its tests, can't write into the job's own traces.
 */
export function traceDir(env: Env = process.env): string {
	const dir = jobTraceDir(env) ?? mkdtempSync(join(tmpdir(), "feanor-traces-"));
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	return dir;
}

export const traceFiles = (dir: string, id: string): TraceFiles => ({
	header: join(dir, `${id}.json`),
	transcript: join(dir, `${id}.jsonl`),
	events: join(dir, `${id}.events`),
});

export function writeHeader(dir: string, header: TraceHeader): void {
	const file = traceFiles(dir, header.id).header;
	// Renamed into place, so a run cut off here never leaves half a header.
	writeFileSync(`${file}.tmp`, JSON.stringify(header), { mode: 0o600 });
	renameSync(`${file}.tmp`, file);
}

/**
 * A captured file's lines, without the empty ones, one at a time since a transcript can be very
 * large. Only `\n` ends a line: `node:readline` also splits at U+2028, which JSON strings can hold.
 */
export async function* readLines(file: string): AsyncGenerator<string> {
	if (!existsSync(file)) return;
	let parts: string[] = [];
	for await (const chunk of createReadStream(file, "utf8")) {
		const [first = "", ...rest] = String(chunk).split("\n");
		parts.push(first);
		for (const next of rest) {
			const line = parts.join("");
			if (line) yield line;
			parts = [next];
		}
	}
	const line = parts.join("");
	if (line) yield line;
}

// ---------- tokens the run has held ----------

const held = new Set<string>();
const TOKENS_FILE = "held-tokens";

/** The file the run's tokens are kept in for the final workflow step, or null outside a job that keeps artifacts. */
export function heldTokensFile(env: Env): string | null {
	const dir = jobTraceDir(env);
	return dir && join(dir, TOKENS_FILE);
}

/** Remembers a GitHub token the run was given, in memory and for the final workflow step. */
export function holdToken(token: string, env: Env = process.env, log: Log = console.log): void {
	if (held.has(token)) return;
	held.add(token);
	const dir = jobTraceDir(env);
	if (!dir) return;
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		appendFileSync(join(dir, TOKENS_FILE), `${token}\n`, { mode: 0o600 });
	} catch {
		log("::warning::Could not save the run's GitHub token for redaction; if this run is cut off, only the token formats are redacted.");
	}
}

/** Every GitHub token the run has held: this process's, and those in the trace folder when it's given. */
export function heldTokens(dir?: string): string[] {
	const file = dir === undefined ? null : join(dir, TOKENS_FILE);
	const saved = file && existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
	return [...new Set([...held, ...saved])];
}

// ---------- telemetry ----------

const text = (v: z.infer<typeof OtlpValue> | undefined): string | null => v?.stringValue ?? null;

/** A number in any of OTLP's forms, or null: a missing or odd value is never read as 0. */
function number(v: z.infer<typeof OtlpValue> | undefined): number | null {
	const raw = v?.doubleValue ?? v?.intValue ?? v?.stringValue;
	if (raw === undefined || raw === "") return null;
	const n = Number(raw);
	return Number.isFinite(n) && n >= 0 ? n : null;
}

/** The `api_request` events in one OTLP logs body. Every other event is dropped. */
export function apiRequests(body: unknown): ApiRequest[] {
	const logs = parse(OtlpLogs, body, "Claude Code telemetry");
	const records = logs.resourceLogs.flatMap((r) => r.scopeLogs).flatMap((s) => s.logRecords);
	return records.flatMap((r) => {
		const a = new Map(r.attributes.map((x) => [x.key, x.value]));
		const ended_at = Date.parse(text(a.get("event.timestamp")) ?? "");
		if (text(a.get("event.name")) !== "api_request" || Number.isNaN(ended_at)) return [];
		return [
			{
				sequence: number(a.get("event.sequence")),
				request_id: text(a.get("request_id")),
				ended_at,
				duration_ms: number(a.get("duration_ms")) ?? 0,
				input_tokens: number(a.get("input_tokens")),
				cache_read_tokens: number(a.get("cache_read_tokens")),
				cache_write_tokens: number(a.get("cache_creation_tokens")),
				output_tokens: number(a.get("output_tokens")),
				cost_usd: number(a.get("cost_usd")),
			},
		];
	});
}

/** Listens on 127.0.0.1, on a free port, and appends each `api_request` event to `file`. */
export function listenTelemetry(file: string, log: Log = console.log): Promise<Telemetry> {
	let warned = false;
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("error", () => {});
		req.on("end", () => {
			try {
				if (req.method === "POST" && req.url === "/v1/logs") {
					const raw = Buffer.concat(chunks);
					const body: unknown = JSON.parse((req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8"));
					for (const e of apiRequests(body)) appendFileSync(file, `${JSON.stringify(e)}\n`, { mode: 0o600 });
				}
			} catch {
				if (!warned) log("::warning::Could not read some of Claude Code's telemetry, so some tokens and costs in this trace may be missing.");
				warned = true;
			}
			// Always accepted: a retry would send the same body again.
			res.setHeader("Content-Type", "application/json");
			res.end("{}");
		});
	});
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (!address || typeof address === "string") return reject(new Error("no port"));
			server.unref();
			resolve({
				url: `http://127.0.0.1:${address.port}`,
				close: () => {
					server.close();
					server.closeAllConnections();
				},
			});
		});
	});
}

/**
 * `claude`'s environment: the job's, without `FACTORY_ARTIFACTS` and any telemetry settings, and with
 * Claude Code's telemetry sent to `telemetryUrl`. The options that add prompts and tool content to it
 * stay off.
 */
export function claudeEnv(env: Env, telemetryUrl: string | null): Env {
	const out = Object.fromEntries(Object.entries(env).filter(([k]) => k !== "FACTORY_ARTIFACTS" && k !== "CLAUDE_CODE_ENABLE_TELEMETRY" && !k.startsWith("OTEL_")));
	if (!telemetryUrl) return out;
	return {
		...out,
		CLAUDE_CODE_ENABLE_TELEMETRY: "1",
		OTEL_LOGS_EXPORTER: "otlp",
		OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
		OTEL_EXPORTER_OTLP_ENDPOINT: telemetryUrl,
		// Sent every second, not every five, so a stage that is cut off loses little.
		OTEL_LOGS_EXPORT_INTERVAL: "1000",
	};
}

// ---------- ending claude ----------

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function signal(pid: number, sig: NodeJS.Signals | 0): boolean {
	try {
		process.kill(-pid, sig);
		return true;
	} catch {
		return false;
	}
}

/** Ends `claude`'s process group: asks first, so it can stop its own commands, then kills it. */
export async function endGroup(pid: number, graceMs = 4000): Promise<void> {
	if (!signal(pid, "SIGTERM")) return;
	for (const until = Date.now() + graceMs; Date.now() < until; await sleep(50)) if (!signal(pid, 0)) return;
	signal(pid, "SIGKILL");
	await sleep(50);
}
