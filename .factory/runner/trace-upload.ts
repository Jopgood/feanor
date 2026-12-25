// Turns a captured trace into what may leave the job (specs/run-traces.md, Redaction and Upload): the
// redacted transcript and its spans. They go to the relay (`POST /runner/spans`, then
// `PUT /runner/transcript`). Without a relay, without a bucket there, or until an upload succeeds,
// they are in the run's artifact instead. run-stage.ts calls it after each stage, and the workflow's
// `Upload unfinished traces` step runs this file for any trace a cut-off run or a failed upload left:
//
//   node .factory/runner/trace-upload.ts
//
// Nothing here fails a run, and no warning shows a value or a piece of the transcript.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { findKnownValue, knownSecrets, redactLine, redactor } from "./redact.ts";
import { causeText, refused, relayUrl, sendRelay } from "./report.ts";
import { parse } from "./schemas/parse.ts";
import { SpansResponse } from "./schemas/relay.ts";
import { ApiRequest, TraceHeader, type TraceSpans } from "./schemas/trace.ts";
import { buildSpans } from "./spans.ts";
import { endGroup, heldTokens, readLines, traceDir, traceFiles } from "./trace-capture.ts";
import type { FetchFn, Log, RelayOptions } from "./types/io.ts";
import type { Secret } from "./types/trace.ts";

/** One request's limit; each is tried twice. */
export const UPLOAD_TIMEOUT_MS = 60_000;
/** The largest transcript the relay takes, compressed. */
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
/** What is left of a tool's result, in characters, when a transcript is still too large without its images. */
const MAX_RESULT = 100 * 1024;

const compress = promisify(gzip);

interface FinishOptions extends RelayOptions {
	log?: Log;
	/** `UPLOAD_TIMEOUT_MS` and `MAX_UPLOAD_BYTES`, for tests. */
	timeoutMs?: number;
	maxBytes?: number;
}

/** The redacted transcript, one parsed line each, and as the file's text, with the spans built from it. */
interface Redacted {
	lines: unknown[];
	transcript: string;
	spans: TraceSpans;
}

/** The stage's `api_request` events. A line cut off mid-write is left out, so its cost shows as unknown. */
async function readEvents(file: string): Promise<ApiRequest[]> {
	const events: ApiRequest[] = [];
	for await (const l of readLines(file))
		try {
			events.push(parse(ApiRequest, JSON.parse(l), "trace events"));
		} catch {
			// Left out.
		}
	return events;
}

const asText = (lines: readonly unknown[]): string => `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;

async function build(dir: string, header: TraceHeader, secrets: readonly Secret[]): Promise<Redacted> {
	const files = traceFiles(dir, header.id);
	const redact = redactor(secrets, { images: header.images });
	const lines: unknown[] = [];
	for await (const l of readLines(files.transcript)) lines.push(redactLine(l, redact));
	// Built from the redacted lines, so a preview is cut after redaction, never before.
	return { lines, transcript: asText(lines), spans: buildSpans(header, lines, await readEvents(files.events)) };
}

// ---------- the artifact ----------

/** A stage's name as part of a file name. */
const fileName = (stage: string): string => stage.replace(/[^\w.-]+/g, "_").slice(0, 80);

/** The trace's two files in the artifact, or none outside a job that keeps artifacts. */
function artifactFiles(header: TraceHeader, artifacts: string | undefined): { transcript: string; spans: string } | null {
	if (!artifacts) return null;
	const name = join(artifacts, "transcripts", `${fileName(header.stage)}.${header.id}`);
	return { transcript: `${name}.jsonl`, spans: `${name}.spans.json` };
}

// ---------- the relay ----------

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `v` with every string in it cut to `MAX_RESULT` characters. */
function cut(v: unknown): unknown {
	if (typeof v === "string") return v.length > MAX_RESULT ? `${v.slice(0, MAX_RESULT)}… [cut: ${v.length} characters]` : v;
	if (Array.isArray(v)) return v.map(cut);
	return isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) : v;
}

/** A transcript line with its tool results cut, in the message and in Claude Code's own copy beside it. */
function cutResults(line: unknown): unknown {
	if (!isObject(line) || line.type !== "user") return line;
	const out = { ...line };
	if ("tool_use_result" in out) out.tool_use_result = cut(out.tool_use_result);
	if (isObject(out.message) && Array.isArray(out.message.content))
		out.message = { ...out.message, content: out.message.content.map((b: unknown) => (isObject(b) && b.type === "tool_result" ? { ...b, content: cut(b.content) } : b)) };
	return out;
}

/** The transcript compressed, without its images and then with its tool results cut if it is over `max`. */
async function packed(out: Redacted, max: number): Promise<Buffer> {
	let gz = await compress(out.transcript);
	if (gz.length <= max) return gz;
	// The lines are redacted already: this pass only takes out the images that `traces.images` kept.
	const plain = out.lines.map(redactor([], { images: false }));
	gz = await compress(asText(plain));
	return gz.length <= max ? gz : compress(asText(plain.map(cutResults)));
}

/** Sends a trace to the relay. False when it has no bucket for the transcript. Throws on failure. */
async function upload(out: Redacted, { env = process.env, fetchFn = fetch, retryDelayMs, timeoutMs = UPLOAD_TIMEOUT_MS, maxBytes = MAX_UPLOAD_BYTES }: FinishOptions): Promise<boolean> {
	// A server error is thrown, so it is retried like a network one: a trace is never stored twice.
	const timed: FetchFn = async (url, init) => {
		const r = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
		if (r.status >= 500 && r.status !== 501) throw new Error(`status ${r.status}`);
		return r;
	};
	const options: RelayOptions = { env, fetchFn: timed, ...(retryDelayMs === undefined ? {} : { retryDelayMs }) };
	const spans = await sendRelay("POST", "spans", "application/json", JSON.stringify(out.spans), options);
	// 409: an earlier try stored the spans, and the answer says whether the transcript is still wanted.
	if (!spans.ok && spans.status !== 409) throw await refused("spans", spans);
	const { transcript } = parse(SpansResponse, await spans.json(), "relay /runner/spans response");
	if (transcript !== "wanted") return transcript === "stored";
	const gz = await packed(out, maxBytes);
	if (gz.length > maxBytes) throw new Error(`the transcript is too large (${gz.length} bytes compressed)`);
	const put = await sendRelay("PUT", `transcript?trace=${encodeURIComponent(out.spans.trace.id)}`, "application/gzip", new Uint8Array(gz), options);
	if (!put.ok && put.status !== 409) throw await refused("transcript", put);
	return true;
}

// ---------- both ----------

/**
 * Handles one trace: the redacted copy goes in the artifact, then to the relay, and leaves the
 * artifact again once the relay has all of it. In that order, a run that ends during the upload still
 * has a copy. True when a copy was kept somewhere.
 *
 * The captured files are then removed, except after a failed upload: the workflow's final step tries
 * that one again. A trace that can't be redacted, or still holds a known value, is not kept at all.
 */
export async function finishTrace(dir: string, id: string, options: FinishOptions = {}): Promise<boolean> {
	const { env = process.env, log = console.log } = options;
	const files = traceFiles(dir, id);
	let stage = "unknown";
	let again = false;
	try {
		const header = parse(TraceHeader, JSON.parse(readFileSync(files.header, "utf8")), "trace header");
		stage = fileName(header.stage);
		const artifact = artifactFiles(header, env.FACTORY_ARTIFACTS);
		const viaRelay = Boolean(relayUrl(env)) && env.FACTORY_DRY_RUN !== "1";
		if (!artifact && !viaRelay) return false;
		const secrets = knownSecrets(env, heldTokens(dir));
		const out = await build(dir, header, secrets);
		const spans = `${JSON.stringify(out.spans, null, "\t")}\n`;
		const blocked = findKnownValue(out.transcript, secrets) ?? findKnownValue(spans, secrets);
		if (blocked) {
			log(`::warning::The trace of stage ${stage} was not kept: the value of ${blocked} was still in it after redaction.`);
			return false;
		}
		if (artifact) {
			mkdirSync(join(artifact.transcript, ".."), { recursive: true });
			writeFileSync(artifact.transcript, out.transcript);
			writeFileSync(artifact.spans, spans);
		}
		if (!viaRelay) return true;
		try {
			if (!(await upload(out, options))) return Boolean(artifact);
			if (artifact) for (const f of Object.values(artifact)) rmSync(f, { force: true });
			return true;
		} catch (e) {
			again = true;
			log(`::warning::Uploading the trace of stage ${stage} failed: ${causeText(e)}${artifact ? ". Its redacted copy is in the run's artifact." : ""}`);
			return Boolean(artifact);
		}
	} catch (e) {
		// Only the kind of error: its message can quote the transcript.
		log(`::warning::The trace of stage ${stage} was not kept: ${e instanceof Error ? e.name : "an error"} while redacting it.`);
		return false;
	} finally {
		if (!again) for (const f of Object.values(files)) rmSync(f, { force: true });
	}
}

/**
 * Handles every trace whose header is still there, ending a `claude` that is still running first. A
 * cut-off stage comes before a failed upload, which already has its copy in the artifact: the step
 * has little time when the relay doesn't answer.
 */
export async function finishUnfinished(dir: string, options: FinishOptions = {}): Promise<number> {
	const { log = console.log } = options;
	const found = readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.map((f) => {
			try {
				return { id: basename(f, ".json"), header: parse(TraceHeader, JSON.parse(readFileSync(join(dir, f), "utf8")), "trace header") };
			} catch {
				return { id: basename(f, ".json"), header: null }; // finishTrace says so, and removes it.
			}
		})
		.sort((a, b) => Number(Boolean(a.header?.status)) - Number(Boolean(b.header?.status)));
	let kept = 0;
	for (const { id, header } of found) {
		if (header?.pid && !header.status) await endGroup(header.pid);
		if (header) log(`Stage ${fileName(header.stage)} ${header.status ? "finished, but its trace wasn't uploaded" : "was cut off"}: keeping its trace.`);
		if (await finishTrace(dir, id, options)) kept++;
	}
	return kept;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const dir = traceDir();
	const kept = await finishUnfinished(dir);
	rmSync(dir, { recursive: true, force: true });
	console.log(`${kept} unfinished ${kept === 1 ? "trace" : "traces"} kept.`);
}
