// The optional export of run traces (specs/run-traces.md, behaviors 26–28): once a trace's spans are
// stored, they are also sent to TRACE_EXPORT_URL as OTLP/HTTP JSON, named by OpenTelemetry's GenAI
// conventions (trace-attributes.ts). It is off without that setting.
//
// Only what D1 holds is sent: structure, names, times, tokens, cost and errors, and the redacted
// previews with TRACE_EXPORT_PREVIEWS. The transcript never is. A failure is one `warn` row, isn't
// retried, and changes nothing about the stored trace. The row never quotes the URL, the headers,
// what `fetch` threw or what the receiver answered, since each can hold a credential.
import type { Span, Tokens, TraceSpans } from "../../runner/schemas/trace.ts";
import { errorData, logIn, withIds } from "./log.ts";
import { ExportResponse } from "./schemas/otlp.ts";
import { ERROR_OTHER, FEANOR, GEN_AI, OPERATION, PROVIDER, SERVICE_NAME } from "./trace-attributes.ts";
import type { RunAccess } from "./types/access.ts";
import type { LogScope } from "./types/activity.ts";
import type { Env } from "./types/env.ts";
import type { AnyValue, KeyValue, OtlpSpan, OtlpTraces } from "./types/otlp.ts";

/** How long the receiver has to answer: OpenTelemetry's own default. */
export const EXPORT_TIMEOUT_MS = 10_000;

/** Whether previews are sent. Only `true` or `1` turns it on, so a typo never sends content. */
const previewsOn = (env: Env): boolean => ["true", "1"].includes((env.TRACE_EXPORT_PREVIEWS ?? "").trim().toLowerCase());

// ---------- the trace as OTLP ----------

const str = (s: string): AnyValue => ({ stringValue: s });
const int = (n: number): AnyValue => ({ intValue: String(Math.round(n)) });

/**
 * Content as a JSON string. The conventions ask for nested OTLP values instead, but Langfuse shows
 * those in OTLP's own encoding (`{"kvlistValue":…}`), and reads the string (checked December 2026).
 */
const json = (v: unknown): AnyValue => str(JSON.stringify(v));

/** Attributes, without the ones that have no value: a number that couldn't be read is left out, never sent as 0. */
const attributes = (all: Record<string, AnyValue | null>): KeyValue[] => Object.entries(all).flatMap(([key, value]) => (value ? [{ key, value }] : []));

const text = (s: string | null): AnyValue | null => (s === null ? null : str(s));
const count = (n: number | null): AnyValue | null => (n === null ? null : int(n));
/** The conventions send a cache count only when it isn't zero. */
const cached = (n: number | null): AnyValue | null => (n ? int(n) : null);
const dollars = (n: number | null): AnyValue | null => (n === null ? null : { doubleValue: n });

/** The sum, or null when there is nothing to add or any part is unknown. */
const sum = (parts: (number | null)[]): number | null => (parts.length ? parts.reduce((a, b) => (a === null || b === null ? null : a + b)) : null);

/** Every input token. Anthropic counts cached ones apart, and the conventions count them in. */
const input = (t: Tokens): number | null => sum([t.input_tokens, t.cache_read_tokens, t.cache_write_tokens]);

const message = (role: string, content: string | null): AnyValue | null => (content === null ? null : json([{ role, parts: [{ type: "text", content }] }]));

/** A tool's arguments, which the conventions want as an object. A preview that was cut isn't JSON any more. */
function toolArguments(preview: string | null): AnyValue | null {
	if (preview === null) return null;
	try {
		const args: unknown = JSON.parse(preview);
		if (typeof args === "object" && args !== null && !Array.isArray(args)) return json(args);
	} catch {
		// Cut, so sent as it is.
	}
	return json({ preview });
}

const nano = (ms: number): string => (BigInt(ms) * 1_000_000n).toString();
const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** A stored trace as an OTLP request. `repo` and `runId` are the OIDC token's, as in D1. */
export function otlpTrace({ trace, spans }: TraceSpans, repo: string, runId: string, previews: boolean): OtlpTraces {
	const traceId = trace.id.replaceAll("-", "").toLowerCase();
	// Random, as OpenTelemetry's SDKs make them: receivers such as Langfuse need them unique across traces.
	const random = hex(crypto.getRandomValues(new Uint8Array(spans.length * 8)));
	const idOf = (seq: number): string => random.slice(seq * 16, seq * 16 + 16);

	const turnsIn = new Map<number, Span[]>();
	for (const s of spans) {
		if (s.type !== "turn" || s.parent === null) continue;
		const turns = turnsIn.get(s.parent);
		if (turns) turns.push(s);
		else turnsIn.set(s.parent, [s]);
	}

	/** An agent's usage is its own turns', so it is unknown when some of the trace's spans were left out. */
	const agent = (s: Span): Record<string, AnyValue | null> => {
		const own = trace.spans_dropped ? [] : (turnsIn.get(s.seq) ?? []);
		return {
			[GEN_AI.operation]: str(OPERATION.agent),
			[GEN_AI.requestModel]: text(s.model),
			[GEN_AI.inputTokens]: count(sum(own.map(input))),
			[GEN_AI.outputTokens]: count(sum(own.map((t) => t.output_tokens))),
			[FEANOR.totalInputTokens]: count(input(s)),
			[FEANOR.totalCacheReadTokens]: count(s.cache_read_tokens),
			[FEANOR.totalCacheWriteTokens]: count(s.cache_write_tokens),
			[FEANOR.totalOutputTokens]: count(s.output_tokens),
			...(previews && { [GEN_AI.inputMessages]: message("user", s.input_preview), [GEN_AI.outputMessages]: message("assistant", s.output_preview) }),
		};
	};

	const described = (s: Span): Pick<OtlpSpan, "name" | "kind"> & { own: Record<string, AnyValue | null> } => {
		switch (s.type) {
			case "stage":
				return {
					name: `${OPERATION.agent} ${s.name}`,
					kind: 1,
					own: {
						...agent(s),
						[GEN_AI.agentName]: str(s.name),
						[GEN_AI.agentRoot]: { boolValue: true },
						[FEANOR.repo]: str(repo),
						[FEANOR.issue]: int(trace.issue),
						[FEANOR.runId]: str(runId),
						[FEANOR.status]: str(trace.status),
						[FEANOR.otherCost]: dollars(trace.other_cost_usd),
						[FEANOR.spansDropped]: cached(trace.spans_dropped),
					},
				};
			// Its name describes one task, and the conventions allow only a name that is used again and again
			// as an agent's or a span's, so it is only in feanor.name.
			case "subagent":
				return { name: OPERATION.agent, kind: 1, own: { ...agent(s), [GEN_AI.toolCallId]: text(s.ref) } };
			case "turn":
				return {
					name: OPERATION.turn,
					kind: 3,
					own: {
						[GEN_AI.operation]: str(OPERATION.turn),
						[GEN_AI.provider]: str(PROVIDER),
						// The model that answered. The one asked for isn't stored.
						[GEN_AI.responseModel]: text(s.model),
						[GEN_AI.responseId]: text(s.ref),
						[GEN_AI.inputTokens]: count(input(s)),
						[GEN_AI.cacheReadTokens]: cached(s.cache_read_tokens),
						[GEN_AI.cacheWriteTokens]: cached(s.cache_write_tokens),
						[GEN_AI.outputTokens]: count(s.output_tokens),
						...(previews && { [GEN_AI.inputMessages]: message("user", s.input_preview), [GEN_AI.outputMessages]: message("assistant", s.output_preview) }),
					},
				};
			case "tool":
				return {
					name: `${OPERATION.tool} ${s.name}`,
					kind: 1,
					own: {
						[GEN_AI.operation]: str(OPERATION.tool),
						[GEN_AI.toolName]: str(s.name),
						[GEN_AI.toolCallId]: text(s.ref),
						...(previews && {
							[GEN_AI.toolArguments]: toolArguments(s.input_preview),
							[GEN_AI.toolResult]: s.output_preview === null ? null : json({ value: s.output_preview }),
						}),
					},
				};
		}
	};

	const sent = spans.map((s): OtlpSpan => {
		const { own, name, kind } = described(s);
		return {
			traceId,
			spanId: idOf(s.seq),
			...(s.parent !== null && { parentSpanId: idOf(s.parent) }),
			name,
			kind,
			startTimeUnixNano: nano(s.started_at),
			endTimeUnixNano: nano(s.started_at + s.duration_ms),
			attributes: attributes({ ...own, [FEANOR.name]: str(s.name), [FEANOR.cost]: dollars(s.cost_usd), [GEN_AI.errorType]: s.error ? str(ERROR_OTHER) : null }),
			...(s.error && { status: { code: 2 } }),
		};
	});
	return { resourceSpans: [{ resource: { attributes: attributes({ [SERVICE_NAME]: str("feanor") }) }, scopeSpans: [{ scope: { name: "feanor" }, spans: sent }] }] };
}

// ---------- sending it ----------

/** Why an export failed, in Feanor's own words, so it is safe to log. */
class ExportError extends Error {
	readonly status: number | undefined;
	constructor(message: string, status?: number) {
		super(message);
		this.status = status;
	}
}

/** TRACE_EXPORT_URL, used as it is written. */
function destination(value: string): string {
	const url = URL.canParse(value) ? new URL(value) : null;
	// `fetch` refuses a URL with a name and password in it.
	if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new ExportError("TRACE_EXPORT_URL isn't an http(s) URL without a password");
	return url.href;
}

/** TRACE_EXPORT_HEADERS, in the format of OTEL_EXPORTER_OTLP_HEADERS: `name=value,name=value`, values percent-encoded. */
export function exportHeaders(value: string | undefined): Headers {
	const headers = new Headers();
	try {
		for (const pair of (value ?? "").split(",")) {
			if (!pair.trim()) continue;
			const at = pair.indexOf("=");
			if (at < 1) throw new Error("no name");
			headers.set(pair.slice(0, at).trim(), decodeURIComponent(pair.slice(at + 1).trim()));
		}
	} catch {
		throw new ExportError("TRACE_EXPORT_HEADERS isn't name=value pairs separated by commas");
	}
	headers.set("Content-Type", "application/json");
	return headers;
}

async function send(env: Env, url: string, body: () => OtlpTraces): Promise<void> {
	const to = destination(url);
	const headers = exportHeaders(env.TRACE_EXPORT_HEADERS);
	const payload = JSON.stringify(body());
	let r: Response;
	let answer: string;
	try {
		// Redirects aren't followed: the headers would go to wherever they lead.
		r = await fetch(to, { method: "POST", headers, body: payload, redirect: "manual", signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS) });
		answer = await r.text();
	} catch (e) {
		throw new ExportError(e instanceof Error && e.name === "TimeoutError" ? `No answer within ${EXPORT_TIMEOUT_MS / 1000} seconds` : "Couldn't reach the destination");
	}
	if (!r.ok) throw new ExportError(`The destination answered ${r.status}`, r.status);
	const refused = rejectedSpans(answer);
	if (refused > 0) throw new ExportError(`The destination refused some spans (${refused})`, r.status);
}

/** How many spans a successful answer says it refused. One that isn't OTLP's shape says nothing about it. */
function rejectedSpans(answer: string): number {
	try {
		return ExportResponse.safeParse(JSON.parse(answer)).data?.partialSuccess?.rejectedSpans ?? 0;
	} catch {
		return 0;
	}
}

/** Sends a trace that was just stored, after the response, when an export is set up. Never throws. */
export function exportTrace(env: Env, scope: LogScope, access: RunAccess, runId: string, stored: TraceSpans): void {
	const url = env.TRACE_EXPORT_URL?.trim();
	if (!url) return;
	const sending = send(env, url, () => otlpTrace(stored, access.repo, runId, previewsOn(env))).catch((e: unknown) => {
		const known = e instanceof ExportError ? e : new ExportError("Couldn't build the export");
		logIn(env, withIds(scope, { repo: access.repo, issue: stored.trace.issue, run_id: runId, stage: stored.trace.stage }), {
			kind: "error", level: "warn", source: "relay", outcome: "failed", message: "Couldn't export a trace", data: errorData("trace export", known, known.status),
		});
	});
	scope.ctx?.waitUntil(sending);
}
