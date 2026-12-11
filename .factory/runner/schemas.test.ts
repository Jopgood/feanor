// One block per file in schemas/: a recorded real payload passes, an extra field
// is kept, a missing optional field passes, and a wrong type throws a SchemaError
// that names the source and the path. Fixtures were recorded from live runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { parse as parseYaml } from "yaml";
import { AutomationMeta, FactoryFile, IssuesTrigger, RunnableBlueprint, WorkerMeta } from "./schemas/blueprint.ts";
import { ResultBlock, ResultLine } from "./schemas/claude.ts";
import {
	ConsolePayload,
	GitHubEvent,
	GitHubReviewPayload,
	IssueCommentPages,
	LinearAgentPayload,
	OidcTokenResponse,
	PullRequest,
	ReviewCommentPages,
} from "./schemas/github.ts";
import { parse, parseOrNull, SchemaError } from "./schemas/parse.ts";
import { AppTokenResponse, SubIssuesResponse } from "./schemas/relay.ts";
import { TaskState } from "./schemas/state.ts";
import { Workflow } from "./schemas/workflow.ts";
import { readState } from "./state.ts";

const dir = import.meta.dirname;
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(dir, "fixtures", name), "utf8"));
const text = (path: string) => readFileSync(join(dir, path), "utf8");

/** Asserts that parsing throws a SchemaError whose message names `source` and `path`. */
function rejects(run: () => unknown, source: string, path: string) {
	assert.throws(run, (e: unknown) => {
		assert.ok(e instanceof SchemaError, "a SchemaError");
		assert.ok(e.message.startsWith(`${source}: `), `names the source: ${e.message}`);
		assert.match(e.message, new RegExp(`at ${path.replace(/[.[\]]/g, "\\$&")}\\b`), `names the path: ${e.message}`);
		return true;
	});
}

describe("schemas/parse.ts", () => {
	test("parse returns the data, and a failure names the source and every failing path", () => {
		assert.deepEqual(parse(OidcTokenResponse, { value: "jwt" }, "OIDC"), { value: "jwt" });
		try {
			parse(LinearAgentPayload, { issue: "9", linear: {} }, "dispatch");
			assert.fail("should throw");
		} catch (e) {
			assert.ok(e instanceof SchemaError);
			assert.equal(e.source, "dispatch");
			for (const path of ["issue", "author", "linear.id", "linear.title"]) assert.match(e.message, new RegExp(`at ${path}\\b`));
		}
	});

	test("parseOrNull logs the error and gives null", () => {
		const logs: string[] = [];
		assert.equal(parseOrNull(OidcTokenResponse, {}, "OIDC", (l) => logs.push(l)), null);
		assert.match(logs[0] ?? "", /^::warning::OIDC: .*\n.*at value/s);
	});
});

describe("schemas/github.ts", () => {
	test("a recorded linear-agent dispatch event passes, keeping unknown fields", () => {
		const event = parse(GitHubEvent, fixture("linear-agent-dispatch.json"), "event");
		assert.equal(event.action, "linear-agent");
		const p = parse(LinearAgentPayload, event.client_payload, "payload");
		assert.equal(p.issue, 96);
		assert.equal(p.linear.identifier, "JOP-94");
		// Not in the schema, kept as sent.
		assert.equal(p.action, "created");
		assert.equal(p.linear.creator, "James Hopgood");
		assert.deepEqual(event.sender, { login: "feanor-factory[bot]", type: "Bot" });
	});

	test("recorded gh api comments, pull and review comments pass", () => {
		const pages = parse(IssueCommentPages, fixture("github-issue-comments.json"), "comments");
		assert.equal(pages.flat().length, 2);
		assert.equal(pages[0]?.[0]?.author_association, "CONTRIBUTOR");
		const pull = parse(PullRequest, fixture("github-pull.json"), "pull");
		assert.equal(pull.head?.ref, "spec/typescript-migration");
		assert.equal(pull.number, 95);
		const comments = parse(ReviewCommentPages, fixture("github-review-comments.json"), "review comments").flat();
		assert.equal(comments[0]?.path, "console/src/App.tsx");
		assert.equal(comments[0]?.line, null);
		assert.equal(comments[0]?.original_line, 135);
	});

	test("missing optional fields pass", () => {
		assert.deepEqual(parse(GitHubEvent, {}, "event"), {});
		assert.deepEqual(parse(ConsolePayload, {}, "console"), {});
		assert.deepEqual(parse(GitHubReviewPayload, { issue: 5 }, "review"), { issue: 5 });
		const p = parse(LinearAgentPayload, { issue: 1, author: "a", linear: { id: "i", identifier: "J-1", url: "u", title: "t", description: "" } }, "payload");
		assert.equal(p.session, undefined);
		assert.deepEqual(parse(PullRequest, {}, "pull"), {});
	});

	test("a wrong type names the source and path", () => {
		const real = parse(LinearAgentPayload, parse(GitHubEvent, fixture("linear-agent-dispatch.json"), "event").client_payload, "payload");
		rejects(() => parse(LinearAgentPayload, { ...real, issue: "96" }, "repository_dispatch linear-agent payload"), "repository_dispatch linear-agent payload", "issue");
		rejects(() => parse(IssueCommentPages, [[{ id: "x", body: "b" }]], "GitHub comments on #3"), "GitHub comments on #3", "[0][0].id");
		rejects(() => parse(OidcTokenResponse, { value: 1 }, "GitHub Actions OIDC token response"), "GitHub Actions OIDC token response", "value");
	});
});

describe("schemas/state.ts", () => {
	const comments = () => parse(IssueCommentPages, fixture("github-issue-comments.json"), "comments").flat();

	test("the recorded state comment passes, keeping unknown fields", () => {
		const saved = readState(comments());
		assert.equal(saved?.commentId, 7467838606);
		assert.equal(saved?.state.issue, 96);
		assert.equal(saved?.state.next, "implement");
		assert.equal(saved?.state.agentSession, "1f3f509f-4169-4f3d-b317-a948735ba62f");
		const extra = parse(TaskState, { ...saved?.state, addedLater: { x: 1 } }, "state");
		assert.deepEqual(extra.addedLater, { x: 1 });
	});

	test("missing optional fields pass, and old plain-URL runs still parse", () => {
		assert.deepEqual(parse(TaskState, {}, "state"), {});
		assert.deepEqual(parse(TaskState, { runs: ["https://x/1"] }, "state").runs, ["https://x/1"]);
	});

	test("a wrong type names the source and path, and readState reads it as no state", () => {
		rejects(() => parse(TaskState, { issue: 3, thread: [{ from: "requester", text: 4 }] }, "task state"), "task state", "thread[0].text");
		const logs: string[] = [];
		const body = `<!-- feanor-state{"issue":"3"}-->`;
		assert.equal(readState([{ id: 7, body }], (l) => logs.push(l)), null);
		assert.match(logs[0] ?? "", /task state in comment 7: .*at issue/s);
		assert.equal(readState([{ id: 8, body: "<!-- feanor-state{oops-->" }], (l) => logs.push(l)), null);
		assert.match(logs[1] ?? "", /task state in comment 8/);
	});
});

describe("schemas/claude.ts", () => {
	test("the recorded stream-json result line passes, keeping unknown fields", () => {
		const line = parse(ResultLine, fixture("claude-result-line.json"), "result line");
		assert.equal(line.is_error, false);
		assert.ok((line.total_cost_usd ?? 0) > 0);
		assert.equal(line.subtype, "success");
		assert.match(line.result ?? "", /```json/);
	});

	test("result blocks: extra fields kept, optional fields may be missing", () => {
		assert.deepEqual(parse(ResultBlock, { next: "wait", extra: 1 }, "block"), { next: "wait", extra: 1 });
		assert.deepEqual(parse(ResultBlock, { next: "end", outputs: null, message: null }, "block"), { next: "end", outputs: null, message: null });
		assert.deepEqual(parse(ResultLine, { type: "result" }, "line"), { type: "result" });
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(ResultBlock, { next: "end", message: 3 }, "worker result block"), "worker result block", "message");
		rejects(() => parse(ResultBlock, {}, "worker result block"), "worker result block", "next");
		rejects(() => parse(ResultLine, { type: "result", total_cost_usd: "1" }, "claude stream-json result line"), "claude stream-json result line", "total_cost_usd");
	});
});

describe("schemas/blueprint.ts", () => {
	const yaml = (path: string): unknown => parseYaml(text(path));
	const front = (path: string): unknown => parseYaml(text(path).split("---\n")[1] ?? "");

	test("Feanor's own factory.yaml, presets, workers and automations pass", () => {
		const f = parse(FactoryFile, yaml("../factory.yaml"), "factory.yaml");
		assert.equal(f.alias, "feanor");
		assert.equal(f.blueprint, undefined);
		const b = parse(RunnableBlueprint, yaml("../presets/pipeline.yaml"), "presets/pipeline.yaml");
		assert.equal(b.start.to, "triage");
		assert.equal(b.stages.breakdown?.creates, "linear-sub-issues");
		assert.equal(parse(RunnableBlueprint, yaml("../presets/bare.yaml"), "presets/bare.yaml").stages.bare?.model, "opus");
		assert.equal(parse(WorkerMeta, front("../workers/builder/worker.md"), "worker").model, "opus");
		assert.equal(parse(WorkerMeta, front("../workers/foreman/worker.md"), "worker").agentType, "FOREMAN");
		const meta = parse(AutomationMeta, front("../automations/github-issues/automation.md"), "automation");
		assert.deepEqual(parse(IssuesTrigger, meta.triggers?.[0], "trigger").filter.labels, ["factory"]);
	});

	test("missing optional fields pass", () => {
		assert.deepEqual(parse(FactoryFile, {}, "factory.yaml"), {});
		assert.deepEqual(parse(FactoryFile, { blueprint: { stages: { s: {} } } }, "factory.yaml"), { blueprint: { stages: { s: {} } } });
		assert.deepEqual(parse(AutomationMeta, { enabled: false }, "automation"), { enabled: false });
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(FactoryFile, { blueprint: { stages: { spec: { to: 3 } } } }, "/repo/.factory/factory.yaml"), "/repo/.factory/factory.yaml", "blueprint.stages.spec.to");
		rejects(() => parse(RunnableBlueprint, { stages: {} }, "factory.yaml blueprint"), "factory.yaml blueprint", "start");
		rejects(() => parse(IssuesTrigger, { filter: { labels: "factory" } }, "automations/github-issues trigger"), "automations/github-issues trigger", "filter.labels");
	});
});

describe("schemas/relay.ts", () => {
	test("responses pass, keep extra fields, and may leave out optional ones", () => {
		const issues = [{ step: 1, title: "Add the seams", identifier: "JOP-40", url: "https://linear.app/x/issue/JOP-40" }];
		assert.deepEqual(parse(SubIssuesResponse, issues, "sub-issues"), issues);
		assert.deepEqual(parse(SubIssuesResponse, [{ step: 1, title: "t", identifier: "J-1", extra: true }], "sub-issues"), [{ step: 1, title: "t", identifier: "J-1", extra: true }]);
		assert.deepEqual(parse(AppTokenResponse, { token: "ghs_x", expires_at: "later" }, "token"), { token: "ghs_x", expires_at: "later" });
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(SubIssuesResponse, [{ step: "1", title: "t", identifier: "J" }], "relay /runner/sub-issues response"), "relay /runner/sub-issues response", "[0].step");
		rejects(() => parse(AppTokenResponse, { token: "" }, "relay /runner/token response"), "relay /runner/token response", "token");
	});
});

describe("schemas/workflow.ts", () => {
	test("Feanor's workflows pass, keeping unknown fields", () => {
		const wf = parse(Workflow, parseYaml(text("../../.github/workflows/factory.yml")), "factory.yml");
		assert.equal(wf.jobs.run?.["timeout-minutes"], 120);
		assert.equal(parse(Workflow, parseYaml(text("../../.github/workflows/ci.yml")), "ci.yml").name, "ci");
	});

	test("missing optional fields pass, and a wrong type names the source and path", () => {
		assert.deepEqual(parse(Workflow, { on: { push: null }, jobs: { a: {} } }, "wf").jobs.a?.steps, []);
		rejects(() => parse(Workflow, { on: {}, jobs: { a: { steps: [{ run: 1 }] } } }, "ci.yml"), "ci.yml", "jobs.a.steps[0].run");
	});
});
