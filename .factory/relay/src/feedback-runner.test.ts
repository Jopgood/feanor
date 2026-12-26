// The runner and the relay together (specs/review-measures.md, behaviors 4–7, 10 and 11): what the
// runner's own code sends, as the relay stores it in D1.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { findingMarker, fixOutcomes, reviewOutcomes } from "../../runner/outcomes.ts";
import { countVotes, openBugsOf } from "../../runner/review.ts";
import type { Finding } from "../../runner/schemas/review.ts";
import type { OpenBug } from "../../runner/schemas/review-files.ts";
import { runStage } from "../../runner/testing.ts";
import relay from "./index.ts";
import { d1, fakeOidc, mockFetch } from "./testing.ts";
import type { TestEnv } from "./testing.ts";

const ORIGIN = "https://relay.example";
const { token, jwks } = fakeOidc(ORIGIN);
const sha = (c: string) => c.repeat(40);

test("a bug through three rounds, then a person's reply, which a later review doesn't replace", async (t) => {
	const env: TestEnv = { DB: d1() };
	env.DB.raw.exec("INSERT INTO installations VALUES (1, 'o/r')");
	mockFetch(t, () => Response.json(jwks));
	const send = (method: string, path: string, body?: string) =>
		relay.fetch(new Request(`${ORIGIN}${path}`, { method, headers: { authorization: `Bearer ${token({ run_id: 77 })}` }, ...(body && { body }) }), env);
	const rows = () => env.DB.raw.prepare("SELECT review_id, seq, source, outcome, set_by, comment_id FROM finding_outcomes ORDER BY id").all().map((r) => ({ ...r }));

	/** One round, as review-run.ts does it: the votes, the review, then the outcomes. */
	const round = async (n: number, open: OpenBug[], real: boolean, commit: string | null) => {
		const reported = { id: open[0]?.id ?? "n1", lens: "security", file: "a.ts", line: 3, title: "It can crash", detail: "On null.", verdict: "bug" as const, severity: "high" as const };
		const votes = [1, 2].map((verifier) => ({ verifier, votes: new Map([[reported.id, { real, verdict: "bug" as const, severity: "high" as const, reason: "" }]]) }));
		const findings: Finding[] = countVotes([reported], votes, 2, open);
		const id = randomUUID();
		const trace_id = randomUUID();
		const review = { id, issue: 5, pr: 7, run_url: "https://github.com/o/r/actions/runs/77", round: n, base_sha: sha("a"), head_sha: sha("b"), full_diff: true, outcome: "fix", preset: "pipeline", trace_id };
		assert.equal((await send("POST", "/runner/reviews", JSON.stringify({ review, findings }))).status, 200);
		const fixes = new Map(open.map((b) => [b.id, { id: b.id, changed: true, note: "Fixed.", commit }]));
		const outcomes = [...fixOutcomes(open, fixes, () => commit), ...reviewOutcomes(open, findings, fixes, trace_id)];
		assert.equal((await send("POST", "/runner/outcomes", JSON.stringify({ pr: 7, outcomes }))).status, 200);
		return openBugsOf({ id, round: n }, findings, open);
	};
	const first = await round(1, [], true, null);
	const second = await round(2, first, true, sha("c"));
	const [bug] = second;
	assert.ok(first[0] && bug && bug.review_id !== first[0].review_id);
	const same = { review_id: first[0].review_id, seq: 1 };
	assert.deepEqual(rows().map((r) => [r.review_id, r.seq, r.source, r.outcome]), [[same.review_id, 1, "implement", "fixed"], [same.review_id, 1, "review", "open"]]);

	// The person replies to the second round's comment, and the runner handles it: twice, as a repeated run does.
	const at = "2026-12-20T10:00:00Z";
	const jim = { user: { login: "jim", type: "User" }, author_association: "OWNER" };
	const reply = { id: 101, pull_request_review_id: 55, in_reply_to_id: 100, ...jim, path: "a.ts", line: 3, body: "Null can't get here.", html_url: "https://x/101", created_at: at };
	const run = () =>
		runStage(t, {
			action: "github-review",
			payload: { issue: 5, pr: 7, review: 55, reviewer: "jim", state: "commented", repo: "o/r" },
			state: { issue: 5, request: "Do it", next: "end", done: true, outputs: {}, thread: [], runs: [] },
			github: {
				"repos/o/r/pulls/7": { base: { ref: "main" } },
				"repos/o/r/pulls/7/reviews/55": { id: 55, ...jim, body: "", html_url: "https://x/r", submitted_at: at },
				"repos/o/r/pulls/7/reviews/55/comments": [reply],
				"repos/o/r/pulls/7/comments": [{ ...reply, id: 100, pull_request_review_id: 50, in_reply_to_id: null, user: { login: "f[bot]", type: "Bot" }, body: findingMarker(bug) }, reply],
			},
			outputs: { outcomes: [{ finding: `${same.review_id}/1`, outcome: "wrong", comment: "line/101", note: "Null can't get here." }], comments: [{ comment: "line/101", result: "unchanged", note: "It was wrong." }] },
			relay: async (method, path, body) => (/^\/runner\/(feedback|outcomes)/.test(path) ? send(method, path, body) : path.startsWith("/runner/steps") ? Response.json({ steps: [] }) : null),
		});
	for (const _ of [1, 2]) {
		const r = await run();
		assert.equal(r.code, 0, r.log);
		assert.equal(rows().length, 3, r.log);
	}
	assert.deepEqual(rows()[2], { ...same, source: "reply", outcome: "wrong", set_by: "jim", comment_id: 101 });
	const comments = env.DB.raw.prepare("SELECT github_id, issue, review_id, seq, result, note, trace_id IS NOT NULL AS traced FROM review_comments").all().map((r) => ({ ...r }));
	assert.deepEqual(comments, [{ github_id: 101, issue: 5, ...same, result: "unchanged", note: "It was wrong.", traced: 1 }]);

	assert.deepEqual(await round(3, second, false, null), []);
	assert.deepEqual(rows().map((r) => `${r.source} ${r.outcome}`), ["implement fixed", "review open", "reply wrong", "review fixed"]);
	const now = JSON.stringify(await (await send("GET", "/runner/feedback?pr=7")).json());
	assert.match(now, /"outcome":\{"outcome":"wrong","source":"reply","set_by":"jim"/);
});
