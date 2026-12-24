// The trace page's two requests, and what the address keeps (specs/run-traces.md, behaviors 22 and 23).
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { createLoader } from "nuqs/server";
import { traceSearch } from "../lib/trace-search.ts";
import { ApiFailure } from "./client.ts";
import { traceQuery, transcriptQuery } from "./traces.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

function answer(make: () => Response): string[] {
	const calls: string[] = [];
	globalThis.fetch = async (input: RequestInfo | URL) => {
		calls.push(String(input));
		return make();
	};
	return calls;
}

const tokens = { input_tokens: 1, cache_read_tokens: null, cache_write_tokens: null, output_tokens: null };
const summary = { id: "t1", issue: 9, run_id: "42", run_url: "https://github.com/o/r/actions/runs/42", stage: "implement", model: "opus", status: "interrupted", started_at: 1, duration_ms: 2, cost_usd: null };
const view = {
	trace: { ...summary, ...tokens, other_cost_usd: null, spans_dropped: 0, transcript_bytes: null },
	spans: [{ ...tokens, seq: 0, parent: null, type: "stage", name: "implement", ref: null, started_at: 1, duration_ms: 2, model: null, cost_usd: null, error: false, input_preview: null, output_preview: null, lines: [0] }],
	run: [summary],
};

test("a trace is read from its repository, with the numbers that couldn't be read as null", async () => {
	const calls = answer(() => Response.json(view));
	const got = await new QueryClient().fetchQuery(traceQuery("O/R", "t1"));
	assert.deepEqual(calls, ["/api/repos/O/R/traces/t1"]);
	assert.equal(got.trace.transcript_bytes, null);
	assert.equal(got.spans[0].cost_usd, null);
});

test("the transcript is split into lines and asked for once", async () => {
	const calls = answer(() => new Response('{"a":1}\n{"b":"é"}'));
	const client = new QueryClient();
	assert.deepEqual(await client.fetchQuery(transcriptQuery("o/r", "t1")), ['{"a":1}', '{"b":"é"}']);
	await client.fetchQuery(transcriptQuery("O/R", "t1"));
	assert.deepEqual(calls, ["/api/repos/o/r/traces/t1/transcript"]);
});

test("a trace or transcript that isn't there is a 404 with the API's reason", async () => {
	answer(() => Response.json({ error: "This trace's full content isn't stored." }, { status: 404 }));
	const is404 = (e: unknown) => e instanceof ApiFailure && e.status === 404 && /isn't stored/.test(e.message);
	await assert.rejects(new QueryClient().fetchQuery(transcriptQuery("o/r", "t1")), is404);
	await assert.rejects(new QueryClient().fetchQuery(traceQuery("o/r", "t1")), is404);
});

test("the address opens a span, a search and Errors only; a span that isn't a number opens none", () => {
	const load = createLoader(traceSearch);
	assert.deepEqual(load("?span=12&q=pnpm+test&errors=true"), { span: 12, q: "pnpm test", errors: true });
	assert.deepEqual(load(""), { span: null, q: "", errors: false });
	assert.equal(load("?span=x").span, null);
});
