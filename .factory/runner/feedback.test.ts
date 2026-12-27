// A person's review that starts a run, end to end: run-stage.ts in a process of its own, with a fake
// `gh`, `claude` and relay (specs/review-measures.md, behaviors 6 and 10–13). The relay's own
// src/feedback-runner.test.ts runs the same against the real relay.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createFeedback, sendOutcomes } from "./feedback.ts";
import { gitIn } from "./git.ts";
import { type CommentAnswer, FeedbackUpload, type NewOutcome, OutcomesUpload, type ReviewComment } from "./schemas/feedback.ts";
import type { TaskState } from "./schemas/state.ts";
import { buildPrompt, loadFactory, MAX_PROMPT_BYTES } from "./run-stage.ts";
import { findingMarker } from "./outcomes.ts";
import { runStage } from "./testing.ts";

const FINDING = { review_id: "6f1c2f0e-3f0b-4c55-9a51-0d6b8a6e2b10", seq: 2 };
const ID = `${FINDING.review_id}/2`;
const at = "2026-12-20T10:00:00Z";
const jim = { user: { login: "jim", type: "User" }, author_association: "OWNER" };
const root = { id: 100, pull_request_review_id: 50, user: { login: "feanor[bot]", type: "Bot" }, author_association: "NONE", path: "a.ts", line: 3, body: `**Bug**\n\n${findingMarker(FINDING)}`, html_url: "https://x/100", created_at: at };
const reply = { id: 101, pull_request_review_id: 55, in_reply_to_id: 100, ...jim, path: "a.ts", line: 3, body: "Wrong: null can't get here.", html_url: "https://x/101", created_at: at };
const github = (body = reply.body) => ({
	"repos/o/r/pulls/7": { html_url: "https://github.com/o/r/pull/7", head: { ref: "work" }, base: { ref: "main" } },
	"repos/o/r/pulls/7/reviews/55": { id: 55, ...jim, body: "", html_url: "https://x/r55", submitted_at: at },
	"repos/o/r/pulls/7/reviews/55/comments": [{ ...reply, body }],
	"repos/o/r/pulls/7/comments": [root, { ...reply, body }],
});
const done: TaskState = { issue: 5, request: "Do it", next: "end", done: true, waiting: null, outputs: { bare: { pr: "https://github.com/o/r/pull/7" } }, thread: [], runs: [], cost_usd: 1 };
const event = { action: "github-review", payload: { issue: 5, pr: 7, review: 55, reviewer: "jim", state: "commented", repo: "o/r" } };

/** A relay with one open finding, that keeps comments and answers once each. */
function fakeRelay() {
	const comments = new Map<number, ReviewComment>();
	const answers = new Map<number, CommentAnswer>();
	const outcomes: NewOutcome[] = [];
	const order: string[] = [];
	const respond = async (method: string, path: string, body: string): Promise<Response | null> => {
		order.push(`${method} ${path.split("?")[0]}`);
		if (path === "/runner/outcomes") outcomes.push(...OutcomesUpload.parse(JSON.parse(body)).outcomes);
		else if (path === "/runner/feedback") {
			const up = FeedbackUpload.parse(JSON.parse(body));
			for (const c of up.comments) if (!comments.has(c.github_id)) comments.set(c.github_id, c);
			for (const a of up.answers) if (!answers.has(a.github_id)) answers.set(a.github_id, a);
		} else if (path === "/runner/feedback?pr=7")
			return Response.json({ findings: [{ ...FINDING, verdict: "bug", severity: "high", file: "a.ts", line: 3, title: "It can crash", detail: "On null.", outcome: null }], comments: [...comments.values()].filter((c) => !answers.has(c.github_id)) });
		else return path === "/runner/steps?issue=5" ? Response.json({ steps: [] }) : null;
		return new Response("ok");
	};
	return { comments, answers, outcomes, order, respond };
}
const settled = { outcomes: [{ finding: ID, outcome: "wrong", comment: "line/101", note: "Null can't get here." }], comments: [{ comment: "line/101", result: "unchanged", note: "It was wrong." }] };
const start = (t: TestContext, relay: ReturnType<typeof fakeRelay>, over: Partial<Parameters<typeof runStage>[1]> = {}) => runStage(t, { ...event, state: done, github: github(), outputs: settled, relay: relay.respond, ...over });

test("a reply to a finding: recorded before the stage, shown to it, and its outcome is the person's", async (t) => {
	const relay = fakeRelay();
	const r = await start(t, relay);
	assert.equal(r.code, 0, r.log);
	assert.deepEqual([...relay.comments.values()].map((c) => [c.kind, c.github_id, c.author, c.finding]), [["line", 101, "jim", FINDING]]);
	const prompt = r.prompts[0] ?? "";
	assert.match(prompt, /## Findings and comments on the pull request[\s\S]*It can crash[\s\S]*"replies_to_finding": "6f1c2f0e-[\w-]+\/2"[\s\S]*## Finish[\s\S]*\noutcomes: [\s\S]*\ncomments: /);
	const [o] = relay.outcomes;
	assert.ok(o?.source === "reply" && relay.outcomes.length === 1);
	assert.deepEqual([o.outcome, o.set_by, o.finding, o.comment.github_id, o.note], ["wrong", "jim", FINDING, 101, "Null can't get here."]);
	assert.ok(o.trace_id);
	assert.deepEqual([relay.answers.get(101)?.result, relay.answers.get(101)?.trace_id], ["unchanged", o.trace_id]);
	const record = relay.order.indexOf("POST /runner/feedback");
	assert.ok(record >= 0 && record < relay.order.indexOf("GET /runner/feedback"));
	// They are in the relay, not in the task state.
	assert.doesNotMatch(r.states.at(-1) ?? "", /"outcomes"|"comments"/);
});

test("an unclear reply records no outcome, whatever else the stage says about it", async (t) => {
	for (const outputs of [{}, { outcomes: [], comments: [] }, { outcomes: [{ finding: ID, outcome: "unclear", comment: "line/101" }] }]) {
		const relay = fakeRelay();
		const r = await start(t, relay, { github: github("Hmm?"), outputs });
		assert.equal(r.code, 0, r.log);
		assert.deepEqual([relay.comments.size, relay.outcomes.length, relay.answers.size], [1, 0, 0]);
	}
});

test("a stopped task: the comments are recorded, and no stage runs", async (t) => {
	const relay = fakeRelay();
	const r = await start(t, relay, { state: { ...done, done: false, stopped: true, next: "bare" } });
	assert.match(r.log, /Task is stopped; review ignored/);
	assert.deepEqual([relay.comments.size, r.prompts.length, r.states.length], [1, 0, 0]);
});

test("a repeated run records nothing twice, and isn't shown what was answered", async (t) => {
	const relay = fakeRelay();
	await start(t, relay);
	const r = await start(t, relay);
	assert.deepEqual([relay.comments.size, relay.answers.size, relay.outcomes.length], [1, 1, 1]);
	assert.doesNotMatch(r.prompts[0] ?? "", /"id": "line\/101"/);
	assert.match(r.log, /::warning::2 of the stage's outcomes and comments on #7 didn't match/);
});

test("a planted secret reaches the relay redacted, in a comment and in what the stage says", async (t) => {
	const relay = fakeRelay();
	const env = { ANTHROPIC_API_KEY: "anthropic-key-Mc1Bf8Gy3Tn5" };
	const token = `ghp_${"a1B2".repeat(9)}`;
	const said = `${env.ANTHROPIC_API_KEY} and ${token}`;
	const r = await start(t, relay, { env, github: github(`Wrong, see ${said}`), outputs: { outcomes: [{ ...settled.outcomes[0], note: said }], comments: [{ ...settled.comments[0], note: said }] } });
	assert.equal(r.code, 0, r.log);
	const sent = JSON.stringify([[...relay.comments.values()], relay.outcomes, [...relay.answers.values()]]);
	assert.equal(sent.match(/\[redacted:ANTHROPIC_API_KEY\] and \[redacted:github-token\]/g)?.length, 3);
	for (const s of [env.ANTHROPIC_API_KEY, token]) assert.ok(!sent.includes(s));
});

test("a relay or a GitHub that fails is a warning, and the stage still runs", async (t) => {
	const { "repos/o/r/pulls/7/comments": _, ...broken } = github();
	const down = fakeRelay();
	const r = await start(t, down, { github: { ...broken, "repos/o/r/pulls/7/comments": [{ id: "odd" }] }, relay: async (m, path, body) => (path.startsWith("/runner/feedback") ? new Response("no", { status: 500 }) : down.respond(m, path, body)) });
	assert.equal(r.code, 0, r.log);
	assert.equal(r.prompts.length, 1);
	assert.match(r.log, /::warning::Recording the comments of a review of #7 failed[\s\S]*::warning::Reading the findings and comments of #7 failed/);
	assert.doesNotMatch(r.prompts[0] ?? "", /## Findings and comments/);
});

test("triage gets the section too, and a run no review started gets none", () => {
	const def = loadFactory(join(import.meta.dirname, ".."));
	const stage = def.factory.blueprint?.stages?.triage ?? assert.fail("no triage");
	const comment: ReviewComment = { kind: "line", github_id: 101, author: "jim", path: "a.ts", line: 3, body: "Wrong", url: "https://x", finding: FINDING, created_at: 1 };
	const prompt = (feedback: { findings: []; comments: ReviewComment[] } | null) => buildPrompt(def, "triage", stage, { issue: 5, request: "r" }, [], undefined, [], feedback);
	assert.match(prompt({ findings: [], comments: [comment] }), /## Findings and comments on the pull request/);
	assert.doesNotMatch(prompt(null), /Findings and comments|\noutcomes: /);
});

test("the section takes only the room the prompt has, in bytes, and is left out with its outputs when there is none", (t) => {
	const logged = t.mock.method(console, "log", () => {});
	const def = loadFactory(join(import.meta.dirname, ".."));
	const stage = def.factory.blueprint?.stages?.implement ?? assert.fail("no implement");
	const comments = Array.from({ length: 20 }, (_, i): ReviewComment => ({ kind: "line", github_id: i, author: "jim", path: "a.ts", line: 3, body: "é€".repeat(300), url: "https://x", finding: null, created_at: i }));
	const findings = Array.from({ length: 20 }, (_, seq) => ({ ...FINDING, seq, verdict: "bug" as const, severity: "high" as const, file: "a.ts", line: 3, title: "漢".repeat(200), detail: "漢".repeat(600), outcome: null }));
	const prompt = (request: string, some = true) => buildPrompt(def, "implement", stage, { issue: 5, request }, [], undefined, [], some ? { findings, comments } : null);
	const bare = Buffer.byteLength(prompt("", false));
	const sizes = [40_000, 20_000, 8_000, 1_000, 0].map((room) => {
		const request = "x".repeat(MAX_PROMPT_BYTES - bare - room);
		const text = prompt(request);
		assert.ok(Buffer.byteLength(text) <= MAX_PROMPT_BYTES, `${room}: ${Buffer.byteLength(text)}`);
		if (room <= 1_000) assert.equal(text, prompt(request, false));
		return text.match(/"id": "line\//g)?.length ?? 0;
	});
	assert.ok((sizes[0] ?? 0) > (sizes[2] ?? 0) && (sizes[2] ?? 0) > 0, String(sizes));
	assert.equal(logged.mock.calls.filter((c) => /has no room for the findings and comments/.test(String(c.arguments[0]))).length, 2);
});

const env = { FEANOR_RELAY_URL: "https://relay.example", ACTIONS_ID_TOKEN_REQUEST_URL: "https://tok.example/", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "r" };

test("one refused outcome doesn't lose the others, and their order is kept", async () => {
	const stored: number[] = [];
	const fetchFn = async (url: string, init?: RequestInit) => {
		if (url.startsWith(env.ACTIONS_ID_TOKEN_REQUEST_URL)) return Response.json({ value: "jwt" });
		const seqs = OutcomesUpload.parse(JSON.parse(String(init?.body))).outcomes.map((o) => o.finding.seq);
		if (seqs.includes(3)) return new Response("not found", { status: 404 });
		stored.push(...seqs);
		return new Response("ok");
	};
	const all = Array.from({ length: 450 }, (_, seq): NewOutcome => ({ source: "review", outcome: "open", finding: { ...FINDING, seq } }));
	await sendOutcomes(7, all, { env, fetchFn });
	assert.deepEqual(stored, all.map((o) => o.finding.seq).filter((n) => n !== 3));
});

test("a fix a stage names is checked against the pull request's branch, fetched as it is now", async () => {
	const origin = mkdtempSync(join(tmpdir(), "origin-"));
	const checkout = mkdtempSync(join(tmpdir(), "checkout-"));
	const git = gitIn(checkout);
	const commit = () => {
		git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x");
		return git("rev-parse", "HEAD").trim();
	};
	gitIn(origin)("init", "-q", "--bare");
	git("init", "-q", "-b", "main");
	git("remote", "add", "origin", origin);
	const base = commit();
	const fix = commit();
	const local = commit();
	git("push", "-q", "origin", `${base}:refs/heads/main`, `${fix}:refs/pull/7/head`);
	const relay = fakeRelay();
	const fetchFn = async (url: string, init?: RequestInit) => (await relay.respond(init?.method ?? "GET", url.replace(env.FEANOR_RELAY_URL, ""), String(init?.body))) ?? Response.json({ value: "jwt" });
	const f = createFeedback({ repo: "o/r", issue: 5, pr: 7, review: 55, checkout, gh: () => JSON.stringify({ base: { ref: "main" } }), relay: { env, fetchFn } });
	const shown = (await f.read()) ?? assert.fail("nothing shown");
	const fixed = (sha: string) => f.recordStage({ outcomes: [{ finding: ID, outcome: "fixed", commit: sha }], comments: [] }, shown, null);
	await fixed(local);
	await fixed(base);
	assert.equal(relay.outcomes.length, 0, "not pushed, or there before the pull request");
	await fixed(fix.slice(0, 10));
	assert.deepEqual(relay.outcomes.map((o) => [o.source, "commit_sha" in o && o.commit_sha]), [["implement", fix]]);
});
