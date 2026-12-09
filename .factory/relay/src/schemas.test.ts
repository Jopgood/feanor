// One block per file in schemas/: a recorded real payload passes, an extra field
// is kept, a missing optional field passes, and a wrong type throws a SchemaError
// that names the source and the path. The pull request review was recorded from
// GitHub's API for Jopgood/feanor#86; the Linear webhook follows Linear's
// AgentSessionEventWebhookPayload with this task's values.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, describe } from "node:test";
import { parse, SchemaError } from "../../runner/schemas/parse.ts";
import { BodyError, parseBody } from "./body.ts";
import { ActionBody, AutomationFrontmatter, Trigger, WorkerFrontmatter } from "./schemas/api.ts";
import { ConsoleSession, SetupSession } from "./schemas/cookies.ts";
import { AgentSessionRow, InstallationIdRow, LinkRow, SessionRow, WorkspaceRow } from "./schemas/d1.ts";
import { ErrorMonitorAlert } from "./schemas/error-monitor.ts";
import { GitHubWebhook, InstallationEvent, PullRequestReviewEvent, SubmittedReviewEvent } from "./schemas/github-webhooks.ts";
import { IssueComments, PullRequest, Reviews, TasksQuery, WorkflowRuns } from "./schemas/github.ts";
import { IssueCreated, LinearToken, LinearWebhook, ParentIssue, SignedBody, Teams } from "./schemas/linear.ts";
import { Jwks, JwtHeader, OidcClaims } from "./schemas/runner-token.ts";
import { RunnerActivity, RunnerBody, RunnerMessage, SubIssuesBody } from "./schemas/runner.ts";

const fixture = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const relayFixture = (name: string) => fixture(`../fixtures/${name}`);
const runnerFixture = (name: string) => fixture(`../../runner/fixtures/${name}`);

/** Asserts that parsing throws a SchemaError whose message names `source` and `path`. */
function rejects(run: () => unknown, source: string, path: string) {
	assert.throws(run, (e: unknown) => {
		assert.ok(e instanceof SchemaError, "a SchemaError");
		assert.ok(e.message.startsWith(`${source}: `), `names the source: ${e.message}`);
		assert.match(e.message, new RegExp(`at ${path.replace(/[.[\]]/g, "\\$&")}\\b`), `names the path: ${e.message}`);
		return true;
	});
}

/** A plain copy of a JSON value with `edit` applied, so fixtures stay untouched. */
function edited(value: unknown, edit: (o: Record<string, unknown>) => void): unknown {
	// A JSON round trip of a JSON object is a plain object again.
	const copy = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
	edit(copy);
	return copy;
}

describe("body.ts", () => {
	test("parseBody throws a BodyError, which is a SchemaError naming the source and path", () => {
		assert.deepEqual(parseBody(ActionBody, { text: "hi" }, "request body"), { text: "hi" });
		assert.throws(() => parseBody(ActionBody, { text: 5 }, "request body"), (e: unknown) => {
			assert.ok(e instanceof BodyError);
			assert.ok(e instanceof SchemaError);
			assert.match(e.message, /^request body: .*\n.*at text/s);
			return true;
		});
	});
});

describe("schemas/github-webhooks.ts", () => {
	test("a recorded pull_request_review passes both review schemas, keeping unknown fields", () => {
		const raw = relayFixture("github-pull-request-review.json");
		assert.equal(parse(GitHubWebhook, raw, "hook").installation?.id, 99000001);
		const loose = parse(PullRequestReviewEvent, raw, "hook");
		assert.equal(loose.review?.author_association, "OWNER");
		const p = parse(SubmittedReviewEvent, raw, "hook");
		assert.equal(p.pull_request.number, 86);
		assert.equal(p.repository.full_name, "Jopgood/feanor");
		// Not in the schema, kept as sent.
		assert.equal(typeof p.review["submitted_at"], "string");
		assert.equal(typeof p.pull_request["merged_at"], "string");
	});

	test("an installation_repositories event passes; missing lists are optional", () => {
		const p = parse(InstallationEvent, relayFixture("github-installation-repositories.json"), "hook");
		assert.equal(p.repositories_added?.[0]?.full_name, "Jopgood/feanor");
		assert.equal(p["repository_selection"], "selected");
		assert.deepEqual(parse(InstallationEvent, { action: "deleted", installation: { id: 9 } }, "hook").repositories, undefined);
		assert.equal(parse(GitHubWebhook, { zen: "Keep it logically awesome." }, "hook").installation, undefined);
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(GitHubWebhook, { installation: { id: "9" } }, "GitHub ping webhook"), "GitHub ping webhook", "installation.id");
		rejects(
			() => parse(InstallationEvent, { installation: { id: 9 }, repositories_added: [{}] }, "GitHub hook"),
			"GitHub hook",
			"repositories_added[0].full_name",
		);
		const noLogin = edited(relayFixture("github-pull-request-review.json"), (o) => {
			// The recorded review has a user object.
			(o["review"] as Record<string, unknown>)["user"] = {};
		});
		rejects(() => parse(SubmittedReviewEvent, noLogin, "review"), "review", "review.user.login");
	});
});

describe("schemas/github.ts", () => {
	test("recorded gh api comments and pull pass, keeping unknown fields", () => {
		const comments = parse(IssueComments, (runnerFixture("github-issue-comments.json") as unknown[][]).flat(), "comments"); // the runner's fixture is slurped pages
		assert.equal(comments.length, 2);
		assert.equal(comments[0]?.["author_association"], "CONTRIBUTOR");
		const pull = parse(PullRequest, runnerFixture("github-pull.json"), "pull");
		assert.equal(pull.head?.ref, "spec/typescript-migration");
		assert.equal(pull["number"], 95);
	});

	test("missing optional fields pass", () => {
		assert.deepEqual(parse(WorkflowRuns, {}, "runs"), {});
		assert.equal(parse(Reviews, [{ id: 1, user: null }], "reviews")[0]?.user, null);
		assert.deepEqual(parse(TasksQuery, { data: { repository: null } }, "tasks"), { data: { repository: null } });
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(WorkflowRuns, { workflow_runs: [{ id: "1" }] }, "GitHub workflow runs"), "GitHub workflow runs", "workflow_runs[0].id");
		rejects(() => parse(PullRequest, { title: "t" }, "GitHub pull request #1"), "GitHub pull request #1", "state");
	});
});

describe("schemas/linear.ts", () => {
	test("an agent session webhook passes, keeping unknown fields", () => {
		const p = parse(LinearWebhook, relayFixture("linear-agent-session-created.json"), "Linear webhook");
		assert.equal(p.type, "AgentSessionEvent");
		assert.equal(p.agentSession?.issue?.identifier, "JOP-95");
		assert.equal(p.agentSession?.creator?.name, "James Hopgood");
		assert.equal(p["promptContext"], '<issue identifier="JOP-95"><title>Migrate the relay Worker to TypeScript</title></issue>');
		assert.equal(parse(SignedBody, p, "signed").webhookTimestamp, 1796633892412);
	});

	test("an OAuth revoke and an issue update pass without an agent session", () => {
		const revoked = parse(LinearWebhook, { type: "OAuthApp", action: "revoked", organizationId: "org1" }, "hook");
		assert.equal(revoked.agentSession, undefined);
		const update = parse(
			LinearWebhook,
			{ type: "Issue", action: "update", organizationId: "org1", data: { id: "i", state: { type: "completed" } }, updatedFrom: { stateId: "s" } },
			"hook",
		);
		assert.equal(update.data?.state?.type, "completed");
		assert.deepEqual(parse(LinearToken, { access_token: "t" }, "token"), { access_token: "t" });
		assert.deepEqual(parse(ParentIssue, { issue: null }, "parent"), { issue: null });
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(LinearWebhook, { type: "AgentSessionEvent" }, "Linear webhook"), "Linear webhook", "organizationId");
		rejects(
			() => parse(LinearWebhook, { organizationId: "o", agentSession: { id: "s", issue: { id: "i" } } }, "Linear webhook"),
			"Linear webhook",
			"agentSession.issue.identifier",
		);
		rejects(() => parse(IssueCreated, { issueCreate: { issue: { id: 1 } } }, "Linear created issue"), "Linear created issue", "issueCreate.issue.id");
		rejects(() => parse(Teams, { teams: { nodes: [{ id: "t", name: "T" }] } }, "Linear teams"), "Linear teams", "teams.nodes[0].projects");
	});
});

describe("schemas/runner-token.ts", () => {
	const claims = {
		iss: "https://token.actions.githubusercontent.com",
		aud: "https://relay.example",
		exp: 1_800_000_600,
		repository: "Jopgood/feanor",
		job_workflow_ref: "Jopgood/feanor/.github/workflows/factory.yml@refs/heads/main",
	};

	test("Actions OIDC claims and GitHub's JWKS pass, keeping unknown fields", () => {
		const c = parse(OidcClaims, claims, "claims");
		assert.equal(c.repository, "Jopgood/feanor");
		assert.equal(c.job_workflow_ref, claims.job_workflow_ref);
		const jwks = parse(Jwks, { keys: [{ kty: "RSA", kid: "k1", n: "abc", e: "AQAB", alg: "RS256", use: "sig" }] }, "jwks");
		assert.equal(jwks.keys?.[0]?.["use"], "sig");
		assert.deepEqual(parse(JwtHeader, { alg: "RS256", typ: "JWT" }, "header"), { alg: "RS256", typ: "JWT" });
		assert.deepEqual(parse(Jwks, {}, "jwks"), {});
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(OidcClaims, { ...claims, exp: "soon" }, "OIDC claims"), "OIDC claims", "exp");
		rejects(() => parse(OidcClaims, { ...claims, repository: undefined }, "OIDC claims"), "OIDC claims", "repository");
		rejects(() => parse(OidcClaims, { ...claims, job_workflow_ref: 1 }, "OIDC claims"), "OIDC claims", "job_workflow_ref");
		rejects(() => parse(Jwks, { keys: [{ kid: "k" }] }, "GitHub Actions JWKS"), "GitHub Actions JWKS", "keys[0].kty");
	});
});

describe("schemas/runner.ts", () => {
	test("runner bodies pass, keeping unknown fields; optional fields may be missing", () => {
		assert.deepEqual(parse(RunnerMessage, { text: "hi", issue: 9, extra: true }, "m"), { text: "hi", issue: 9, extra: true });
		assert.deepEqual(parse(RunnerBody, {}, "b"), {});
		const s = parse(SubIssuesBody, { issue: "JOP-72", steps: [{ title: "One" }] }, "s");
		assert.equal(s.steps[0]?.title, "One");
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(RunnerMessage, { text: "" }, "runner message"), "runner message", "text");
		rejects(() => parse(RunnerActivity, { type: "shout", body: "x" }, "runner activity"), "runner activity", "type");
		rejects(() => parse(SubIssuesBody, { issue: "I", steps: [{ title: "  " }] }, "runner sub-issues"), "runner sub-issues", "steps[0].title");
		rejects(() => parse(SubIssuesBody, { issue: "I", steps: Array(21).fill({ title: "t" }) }, "runner sub-issues"), "runner sub-issues", "steps");
	});
});

describe("schemas/api.ts", () => {
	test("bodies and definition frontmatter pass, keeping unknown fields", () => {
		assert.deepEqual(parse(ActionBody, {}, "body"), {});
		assert.deepEqual(parse(ActionBody, { text: "Yes", extra: 1 }, "body"), { text: "Yes", extra: 1 });
		assert.equal(parse(WorkerFrontmatter, { model: "sonnet", tools: ["Read"] }, "w")["tools"]?.toString(), "Read");
		assert.equal(parse(AutomationFrontmatter, { displayName: "X" }, "a").displayName, "X");
		assert.deepEqual(parse(Trigger, { provider: "github", filter: {} }, "t"), { provider: "github", filter: {} });
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(ActionBody, { text: ["no"] }, "request body"), "request body", "text");
		rejects(() => parse(AutomationFrontmatter, { enabled: "yes" }, "automations/a frontmatter"), "automations/a frontmatter", "enabled");
	});
});

describe("schemas/cookies.ts", () => {
	test("session payloads pass, keeping unknown fields; optional ones may be missing", () => {
		const c = parse(ConsoleSession, { login: "james", id: 7, tok: "x.y", exp: 1, v: 2 }, "cookie");
		assert.equal(c["v"], 2);
		assert.deepEqual(parse(SetupSession, { exp: 1 }, "cookie"), { exp: 1 });
		assert.deepEqual(parse(SetupSession, { org: "o", inst: [1], exp: 1 }, "cookie").inst, [1]);
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(ConsoleSession, { login: "", id: 7, tok: "t", exp: 1 }, "console cookie"), "console cookie", "login");
		rejects(() => parse(SetupSession, { inst: ["1"], exp: 1 }, "setup cookie"), "setup cookie", "inst");
	});
});

describe("schemas/d1.ts", () => {
	test("rows pass, keeping unknown columns; nullable columns may be null", () => {
		const w = parse(WorkspaceRow, { app_token_enc: "a", refresh_token_enc: null, app_user_id: null, expires_at: null, created_at: "now" }, "row");
		assert.equal(w["created_at"], "now");
		assert.deepEqual(parse(SessionRow, { repo: "o/r", tracking_issue: null }, "row"), { repo: "o/r", tracking_issue: null });
		assert.deepEqual(parse(AgentSessionRow, { linear_issue_id: "i" }, "row"), { linear_issue_id: "i" });
		assert.equal(parse(LinkRow, { linear_org_id: "o", linear_team_id: "t", linear_project_id: "", repo: "o/r" }, "row").repo, "o/r");
	});

	test("a wrong type names the source and path", () => {
		rejects(() => parse(InstallationIdRow, { id: "9" }, "D1 installations"), "D1 installations", "id");
		rejects(() => parse(WorkspaceRow, {}, "D1 workspaces"), "D1 workspaces", "app_token_enc");
	});
});

describe("schemas/error-monitor.ts", () => {
	test("any alert object is forwarded whole; anything else is rejected", () => {
		const alert = { type: "issue.created", issue: { title: "TypeError" }, data: [1] };
		assert.deepEqual(parse(ErrorMonitorAlert, alert, "alert"), alert);
		assert.throws(() => parse(ErrorMonitorAlert, [alert], "error monitor alert"), /error monitor alert: .*expected object/s);
	});
});
