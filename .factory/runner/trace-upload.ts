// Turns a captured trace into what may leave the job (specs/run-traces.md, Redaction): the redacted
// transcript and its spans, in the run's artifact. run-stage.ts calls it after each stage, and the
// workflow's `Upload unfinished traces` step runs this file for any trace a cut-off run left behind:
//
//   node .factory/runner/trace-upload.ts
//
// Nothing here fails a run, and no warning shows a value or a piece of the transcript.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findKnownValue, knownSecrets, redactLine, redactor } from "./redact.ts";
import { parse } from "./schemas/parse.ts";
import { ApiRequest, TraceHeader } from "./schemas/trace.ts";
import { buildSpans } from "./spans.ts";
import { endGroup, heldTokens, readLines, traceDir, traceFiles } from "./trace-capture.ts";
import type { Env, Log } from "./types/io.ts";
import type { Secret, TraceSpans } from "./types/trace.ts";

interface FinishOptions {
	env?: Env;
	log?: Log;
}

/** The redacted transcript and the spans built from it. `blocked` names a secret still in the output. */
type Finished = { blocked: string } | { transcript: string; spans: string };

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

async function build(dir: string, header: TraceHeader, secrets: readonly Secret[]): Promise<Finished> {
	const files = traceFiles(dir, header.id);
	const redact = redactor(secrets, { images: header.images });
	const lines: unknown[] = [];
	for await (const l of readLines(files.transcript)) lines.push(redactLine(l, redact));
	// Built from the redacted lines, so a preview is cut after redaction, never before.
	const spans: TraceSpans = buildSpans(header, lines, await readEvents(files.events));
	const out = { transcript: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, spans: `${JSON.stringify(spans, null, "\t")}\n` };
	const blocked = findKnownValue(out.transcript, secrets) ?? findKnownValue(out.spans, secrets);
	return blocked ? { blocked } : out;
}

/** A stage's name as part of a file name. */
const fileName = (stage: string): string => stage.replace(/[^\w.-]+/g, "_").slice(0, 80);

/**
 * Writes one trace to the artifact and removes the captured files, whatever happened. True when it
 * was written. A trace that can't be redacted, or still holds a known value, is not kept at all.
 */
export async function finishTrace(dir: string, id: string, { env = process.env, log = console.log }: FinishOptions = {}): Promise<boolean> {
	const files = traceFiles(dir, id);
	let stage = "unknown";
	try {
		const header = parse(TraceHeader, JSON.parse(readFileSync(files.header, "utf8")), "trace header");
		stage = fileName(header.stage);
		const artifacts = env.FACTORY_ARTIFACTS;
		if (!artifacts) return false;
		const out = await build(dir, header, knownSecrets(env, heldTokens(dir)));
		if ("blocked" in out) {
			log(`::warning::The trace of stage ${stage} was not kept: the value of ${out.blocked} was still in it after redaction.`);
			return false;
		}
		const folder = join(artifacts, "transcripts");
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, `${stage}.${header.id}.jsonl`), out.transcript);
		writeFileSync(join(folder, `${stage}.${header.id}.spans.json`), out.spans);
		return true;
	} catch (e) {
		// Only the kind of error: its message can quote the transcript.
		log(`::warning::The trace of stage ${stage} was not kept: ${e instanceof Error ? e.name : "an error"} while redacting it.`);
		return false;
	} finally {
		for (const f of Object.values(files)) rmSync(f, { force: true });
	}
}

/** Handles every trace whose header is still there, ending a `claude` that is still running first. */
export async function finishUnfinished(dir: string, options: FinishOptions = {}): Promise<number> {
	const { log = console.log } = options;
	let kept = 0;
	for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
		const id = basename(f, ".json");
		try {
			const header = parse(TraceHeader, JSON.parse(readFileSync(join(dir, f), "utf8")), "trace header");
			if (header.pid && !header.status) await endGroup(header.pid);
			log(`Stage ${fileName(header.stage)} ${header.status ? "finished, but its trace wasn't handled" : "was cut off"}: keeping its trace.`);
		} catch {
			// finishTrace says so, and removes it.
		}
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
