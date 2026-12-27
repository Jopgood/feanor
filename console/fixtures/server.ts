// Fixture API for the console: the real relay API (.factory/relay/src/api.ts)
// running against a fake GitHub with two linked repositories and seeded tasks, so
// every view can be shown and every action tried without a token or real runs. Add a
// project runs the relay's real `/api/projects/*` routes over the world in projects.ts.
//
//   pnpm fixtures        # serves http://localhost:8787, then `pnpm dev`
//
// A task from New task starts after a few seconds, and its triage stage asks a question. #14 has three
// delivery steps: the first has merged, the second can start, and the third waits for it.
//
// FIXTURES_EMPTY=1 seeds no tasks, runs or activity, FIXTURES_NO_REPOS=1 connects no repositories to
// Linear (they still show: a repository is the user's once the App is installed and they can push),
// FIXTURES_BROKEN=1 makes Jopgood/marky fail to load, FIXTURES_NO_LINEAR=1 leaves the
// session without a Linear workspace (Connect Linear), FIXTURES_NO_IMAGES=1 leaves out the image
// storage, FIXTURE_USER names the fake user.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { handleApi } from "../../.factory/relay/src/api.ts";
import { consoleCookie, consoleCookieWithOrg, readConsoleSession } from "../../.factory/relay/src/console-session.ts";
import { systemAccess } from "../../.factory/relay/src/data/access.ts";
import { saveOrigin } from "../../.factory/relay/src/data/origins.ts";
import { addStepTask, markStepStarted, setStepMirror } from "../../.factory/relay/src/data/step-tasks.ts";
import { d1, fakeR2 } from "../../.factory/relay/src/testing.ts";
import { writeState } from "../../.factory/runner/state.ts";
import type { TaskOrigin, TaskState } from "../../.factory/runner/schemas/state.ts";
import type { Env } from "../../.factory/relay/src/types/env.ts";
import type { AuthFn } from "../../.factory/relay/src/types/config.ts";
import { seedActivity } from "./activity.ts";
import { appPrivateKey, isProject, linear, ORG, projectsGitHub, secretBodyProblem, seedProjects } from "./projects.ts";
import { seedReviews } from "./reviews.ts";
import { seedTraces, stepTraceIds } from "./traces.ts";
import type { Dispatch, FixtureIssue, FixturePull, FixtureRepo, FixtureRun, GitHubBody, ProjectBody } from "./types/fixtures.ts";

const FEANOR = "Jopgood/feanor";
const MARKY = "Jopgood/marky";
const FACTORY: Record<string, string> = { [FEANOR]: join(fileURLToPath(import.meta.url), "../../../.factory"), [MARKY]: join(fileURLToPath(import.meta.url), "../marky/.factory") };
const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
const run = (n: number, repo: string = FEANOR): string => `https://github.com/${repo}/actions/runs/${n}`;

/** A Linear task's origin. */
const inLinear = (ref: string): TaskOrigin => ({ integration: "linear", displayName: "Linear", can: { converse: true, reread: true, steps: true }, ref, session: `sess-${ref}`, thread: null });
const state = (o: TaskState): TaskState => ({ outputs: {}, runs: [], thread: [], cost_usd: 1.2, waiting: null, ...o });
const feanorIssues: FixtureIssue[] = process.env.FIXTURES_EMPTY ? [] : [
	{
		number: 9,
		title: "1px border gap where the tab bar meets the sidebar",
		min: 4,
		state: state({
			issue: 9, origin: inLinear("l9"), next: "spec", waiting: "spec",
			request: "author: James\nURL: https://linear.app/jopgood/issue/JOP-9/border-gap\ntitle: JOP-9 border gap",
			outputs: { triage: { goal: "Change", complexity: "Small, one open choice", spec_pr: "https://github.com/Jopgood/feanor/pull/5" } },
			runs: [{ url: run(901), stage: "triage" }, { url: run(902), stage: "spec" }],
			thread: [
				{ from: "requester", text: "James (in Linear): There is a 1px gap where the tab bar meets the sidebar in dark mode." },
				{ from: "factory/triage", text: "Reproduced. The sidebar and tab bar borders both draw, a pixel apart. The fix touches shared layout tokens, so I wrote a spec." },
				{ from: "factory/spec", text: "The spec is in a draft PR. One question: should the **sidebar border** own the seam, or the tab bar?" },
			],
		}),
	},
	{
		number: 8, title: "Right-click an image to copy it", min: 9,
		state: state({
			issue: 8, next: "implement", request: "author: @ada\ntitle: Right-click an image to copy it",
			outputs: { triage: { goal: "Change" } }, runs: [{ url: run(801), stage: "triage" }, { url: run(802), stage: "implement" }],
			thread: [{ from: "factory/triage", text: "Small change. Going straight to implement." }],
		}),
	},
	{
		number: 7, title: "Pasting into the link popover duplicates the autofilled URL", min: 60,
		state: state({
			issue: 7, next: "implement", waiting: "implement", request: "author: @james\ntitle: Pasting into the link popover",
			failed: { stage: "implement", error: "The `implement` stage did not finish cleanly. Reply here to retry it.\n\nClaude Code exited with status 1: tests failed in link-popover.test.ts." },
			outputs: { triage: { goal: "Change" } }, runs: [{ url: run(701), stage: "triage" }, { url: run(702), stage: "implement" }],
			thread: [{ from: "factory/triage", text: "Reproduced with a failing test." }],
		}),
	},
	{
		number: 14, title: "Export notes as PDF, with a preview", min: 200,
		state: state({
			issue: 14, origin: inLinear("l14"), done: true, next: "end", request: "Requested by James in Linear:\n\nExport a note as PDF.\n\nURL: https://linear.app/jopgood/issue/JOP-14/pdf-export\ntitle: JOP-14 PDF export",
			outputs: { triage: { goal: "Change" }, spec: { spec_pr: "https://github.com/Jopgood/feanor/pull/19" }, breakdown: { spec: "specs/pdf-export.md" } },
			runs: [{ url: run(1401), stage: "triage" }, { url: run(1402), stage: "spec" }, { url: run(1403), stage: "breakdown" }],
			thread: [{ from: "factory/handoff", text: "The spec has three steps. Merge the spec, then start the first one in the console or in Linear." }],
		}),
	},
	{
		number: 15, title: "Render a note to PDF", min: 120,
		state: state({
			issue: 15, origin: inLinear("l15"), done: true, next: "end", request: "Requested by james in console:\n\nStep 1 of 3 of #14.\n\nURL: https://linear.app/jopgood/issue/JOP-15/render-a-note\ntitle: JOP-15 Render a note to PDF",
			outputs: { triage: { goal: "Change" }, implement: { pr: "https://github.com/Jopgood/feanor/pull/20" } }, runs: [{ url: run(1501), stage: "implement" }],
			thread: [{ from: "factory/handoff", text: "Delivered: **PR #20** renders a note to PDF." }],
		}),
	},
	// The other steps haven't started, so they are only issues.
	{ number: 16, title: "Add the export dialog with its preview", min: 200, createdAt: ago(200), body: "Step 2 of 3 of #14.\n\nThe spec is approved: `specs/pdf-export.md`. Implement only this step.", state: null },
	{ number: 17, title: "Export several notes at once", min: 200, createdAt: ago(200), body: "Step 3 of 3 of #14.\n\nThe spec is approved: `specs/pdf-export.md`. Implement only this step.", state: null },
	{
		number: 10, title: "Opening a comment thread replaces the note with an error", min: 1440,
		state: state({
			issue: 10, origin: inLinear("l10"), done: true, next: "end", request: "author: James\nURL: https://linear.app/jopgood/issue/JOP-10/x",
			outputs: { triage: { goal: "Change" }, implement: { pr: "https://github.com/Jopgood/feanor/pull/12" }, handoff: {} },
			runs: [{ url: run(1001), stage: "triage" }, { url: run(1002), stage: "implement" }],
			thread: [{ from: "factory/handoff", text: "Delivered: **PR #12** is ready for review." }],
		}),
	},
	{
		number: 6, title: "Remember the last open folder", min: 7000,
		state: state({
			issue: 6, done: true, next: "end", request: "author: @ada\ntitle: Remember the last open folder",
			outputs: { triage: { goal: "Change" }, implement: { pr: "https://github.com/Jopgood/feanor/pull/18" } }, runs: [{ url: run(601), stage: "implement" }],
			thread: [{ from: "factory/handoff", text: "Delivered: **PR #18** is ready for review." }],
		}),
	},
	{
		number: 2, title: 'Add "Copy folder path" to sidebar folder menus', min: 2880,
		state: state({
			issue: 2, origin: inLinear("l2"), done: true, next: "end", request: "author: James",
			outputs: { triage: { goal: "Change" }, implement: { pr: "https://github.com/Jopgood/feanor/pull/13" } }, runs: [{ url: run(201), stage: "triage" }],
			thread: [{ from: "factory/handoff", text: "Delivered." }],
		}),
	},
];

const feanorRuns: FixtureRun[] = process.env.FIXTURES_EMPTY ? [] : [
	{ id: 802, name: "factory #8 linear-comment", status: "in_progress", min: 9 },
	{ id: 902, name: "factory #9 linear-comment", status: "completed", conclusion: "success", min: 14, secs: 148 },
	{ id: 901, name: "factory #9 linear-issue", status: "completed", conclusion: "success", min: 22, secs: 61 },
	{ id: 702, name: "factory #7 linear-comment", status: "completed", conclusion: "failure", min: 62, secs: 412 },
	{ id: 1002, name: "factory #10 linear-comment", status: "completed", conclusion: "success", min: 1452, secs: 1290 },
	{ id: 500, name: "factory #- schedule", status: "completed", conclusion: "skipped", min: 30, secs: 3 },
];

// The second repository: its own blueprint (fixtures/marky/.factory), tasks and runs.
const markyIssues: FixtureIssue[] = process.env.FIXTURES_EMPTY ? [] : [
	{
		number: 3, title: "Tables lose their alignment row on export", min: 12,
		state: state({
			issue: 3, origin: inLinear("l3"), next: "implement", waiting: "triage",
			request: "author: James\nURL: https://linear.app/jopgood/issue/JOP-30/tables\ntitle: JOP-30 Tables lose alignment",
			runs: [{ url: run(301, MARKY), stage: "triage" }],
			thread: [{ from: "factory/triage", text: "Is the alignment row meant to survive a **copy as HTML** too, or only Markdown export?" }],
		}),
	},
	{
		number: 4, title: "Keyboard shortcut for strikethrough", min: 3,
		state: state({
			issue: 4, next: "implement", request: "author: @james\ntitle: Keyboard shortcut for strikethrough",
			outputs: { triage: { goal: "change" } }, runs: [{ url: run(401, MARKY), stage: "triage" }, { url: run(402, MARKY), stage: "implement" }],
			thread: [{ from: "factory/triage", text: "Small change, going straight to implement." }],
		}),
	},
	{
		number: 5, title: "Word count in the status bar", min: 4000,
		state: state({
			issue: 5, done: true, next: "end", request: "author: @ada",
			outputs: { triage: { goal: "change" }, handoff: { summary: "Word count shipped." } }, runs: [{ url: run(501, MARKY), stage: "implement" }],
			thread: [{ from: "factory/handoff", text: "Delivered." }],
		}),
	},
];
const markyRuns: FixtureRun[] = process.env.FIXTURES_EMPTY ? [] : [
	{ id: 402, name: "factory #4 github-issues", status: "in_progress", min: 3 },
	{ id: 301, name: "factory #3 linear-issue", status: "completed", conclusion: "success", min: 13, secs: 95 },
	{ id: 501, name: "factory #5 linear-comment", status: "completed", conclusion: "success", min: 4010, secs: 610 },
];

const DATA: Record<string, FixtureRepo> = { [FEANOR]: { issues: feanorIssues, runs: feanorRuns }, [MARKY]: { issues: markyIssues, runs: markyRuns } };

const asRun = (r: FixtureRun, repo: string) => ({
	id: r.id, name: r.name, status: r.status, conclusion: r.conclusion ?? null, event: "repository_dispatch",
	html_url: run(r.id, repo), created_at: ago(r.min), run_started_at: ago(r.min),
	updated_at: new Date(Date.now() - r.min * 60_000 + (r.secs ?? 0) * 1000).toISOString(),
});

// A string is sent raw (file contents, empty bodies); anything else as JSON.
const reply = (data: unknown, status = 200): Response =>
	new Response(data === "" ? null : typeof data === "string" ? data : JSON.stringify(data), { status });
const root = (repo: string): string => {
	const dir = FACTORY[repo];
	if (!dir) throw new Error(`No fixture .factory for ${repo}`);
	return dir;
};
const file = (repo: string, p: string): string => readFileSync(join(root(repo), p), "utf8");
const ls = (repo: string, p: string) => readdirSync(join(root(repo), p), { withFileTypes: true }).map((d) => ({ name: d.name, type: d.isDirectory() ? "dir" : "file" }));


// Pull requests for the panel: #5 a draft with a held check, #12 ready with review
// threads, #13 merged, #18 closed. Tasks with no pull request (7, 8) show no panel.
const PULL = "https://github.com/Jopgood/feanor/pull";
const at = (min: number): string => ago(min);
const pulls: Record<string, FixturePull> = {
	5: { title: "Spec: border gap between tab bar and sidebar", draft: true, state: "open", changed_files: 1, additions: 64, deletions: 0, sha: "s5" },
	12: { title: "JOP-10 Opening a comment thread keeps the note", draft: false, state: "open", changed_files: 6, additions: 148, deletions: 31, sha: "s12" },
	18: { title: "Remember the last open folder", draft: false, state: "closed", changed_files: 2, additions: 31, deletions: 3, sha: "s18" },
	19: { title: "Spec: export notes as PDF", draft: false, state: "closed", merged: true, changed_files: 1, additions: 88, deletions: 0, sha: "s19" },
	20: { title: "JOP-15 Render a note to PDF", draft: false, state: "closed", merged: true, changed_files: 5, additions: 210, deletions: 12, sha: "s20" },
	13: { title: "Add Copy folder path to sidebar folder menus", draft: false, state: "closed", merged: true, changed_files: 3, additions: 42, deletions: 4, sha: "s13" },
};
const checkRuns: Record<string, { name: string; status: string; conclusion: string | null }[]> = {
	s5: [{ name: "relay tests", status: "queued", conclusion: null }],
	s12: [
		{ name: "runner tests", status: "completed", conclusion: "success" },
		{ name: "console build", status: "completed", conclusion: "success" },
		{ name: "console tests", status: "in_progress", conclusion: null },
	],
	s13: [{ name: "relay tests", status: "completed", conclusion: "success" }],
};
const heldRuns: Record<string, { name: string; conclusion: string; html_url: string }[]> = { s5: [{ name: "CI", conclusion: "action_required", html_url: run(555) }] };
const reviewThreads: Record<string, unknown[]> = {
	12: [
		{ isResolved: false, comments: { nodes: [{ author: { login: "James" }, body: "This swallows the error. Show it in the note instead.", path: "console/src/views/Tasks.tsx", line: 212, url: `${PULL}/12#discussion_r1`, createdAt: at(50), pullRequestReview: { databaseId: 31 } }] } },
		{ isResolved: false, comments: { nodes: [{ author: { login: "James" }, body: "Can this reuse the existing `Value` component?", path: "console/src/lib/format.ts", line: 40, url: `${PULL}/12#discussion_r2`, createdAt: at(49), pullRequestReview: { databaseId: 31 } }] } },
		{ isResolved: true, comments: { nodes: [{ author: { login: "James" }, body: "Nit: rename.", path: "README.md", line: 3, url: `${PULL}/12#discussion_r3`, createdAt: at(80), pullRequestReview: { databaseId: 30 } }] } },
	],
};
const reviewsOf: Record<string, unknown[]> = { 12: [{ id: 31, user: { login: "James", type: "User" }, author_association: "OWNER", state: "CHANGES_REQUESTED", body: "Two things to fix.", submitted_at: at(48), html_url: `${PULL}/12#pullrequestreview-31` }] };

function pullRequests(path: string, url: string): Response | null {
	let m: RegExpExecArray | null;
	if ((m = /\/pulls\/(\d+)\/reviews$/.exec(path))) return reply(reviewsOf[m[1] ?? ""] ?? []);
	if ((m = /\/pulls\/(\d+)$/.exec(path))) {
		const p = pulls[m[1] ?? ""];
		if (!p) return reply({ message: "Not Found" }, 404);
		const repo = { full_name: "Jopgood/feanor" };
		return reply({ ...p, html_url: `${PULL}/${m[1]}`, merged: p.merged ?? false, head: { sha: p.sha, ref: `factory/${m[1]}`, repo }, base: { repo } });
	}
	if ((m = /\/commits\/(\w+)\/check-runs$/.exec(path)))
		return reply({ check_runs: (checkRuns[m[1] ?? ""] ?? []).map((c, i) => ({ ...c, html_url: `https://github.com/Jopgood/feanor/runs/${i}` })) });
	const sha = new URL(url).searchParams.get("head_sha");
	if (path.endsWith("/actions/runs") && sha) return reply({ workflow_runs: heldRuns[sha] ?? [] });
	return null;
}

/** Each step's tracking issue, with the pull request that closes it (step-tasks.ts). */
function stepIssues(query: string, issues: FixtureIssue[]): Response {
	const nodes = [...query.matchAll(/i(\d+):issue/g)].map(([, n]) => {
		const s = issues.find((i) => i.number === Number(n))?.state;
		const url = s?.outputs?.implement?.pr;
		const number = typeof url === "string" ? url.split("/").at(-1) : undefined;
		const linked = number === undefined ? [] : [{ number: Number(number), url, merged: pulls[number]?.merged ?? false, repository: { nameWithOwner: FEANOR } }];
		return [`i${n}`, { state: "OPEN", comments: { nodes: s ? [{ databaseId: Number(n), body: writeState(s) }] : [] }, closedByPullRequestsReferences: { nodes: linked } }];
	});
	return reply({ data: { repository: Object.fromEntries(nodes) } });
}

/** The first run of a task from New task: it starts, then triage asks a question, which waits in the console. */
function started(i: FixtureIssue, runs: FixtureRun[], p: Dispatch["client_payload"], repo: string): void {
	const r: FixtureRun = { id: 9000 + runs.length, name: `factory #${i.number} factory-event`, status: "in_progress", min: 0 };
	runs.unshift(r);
	const { issue: _, ...origin } = p.origin ?? { issue: null, integration: "console", displayName: "Console", ref: `${repo.toLowerCase()}#${i.number}` };
	setTimeout(() => {
		r.status = "completed";
		r.conclusion = "success";
		i.min = 0;
		i.state = state({
			issue: i.number, next: "triage", waiting: "triage", cost_usd: 0.31,
			origin,
			// As the runner writes it (run-stage.ts, eventTask).
			request: `Requested by ${p.author} in Console:\n\n${p.item?.description ?? ""}\n\nURL: ${p.item?.url}\nGitHub tracking issue: ${p.item?.url}\ntitle: #${i.number} ${i.title}\ndescription:\n${p.item?.description ?? ""}`,
			runs: [{ url: run(r.id, repo), stage: "triage" }],
			thread: [{ from: "factory/triage", text: "I can reproduce this. One question before I start: should it change for **everyone**, or only behind a setting?" }],
		});
	}, 6000);
}

// What the runner would do with each console event, in miniature.
function dispatched({ issues, runs }: FixtureRepo, repo: string, { event_type, client_payload: p }: Dispatch): void {
	// A stop names its task only in the origin (dispatch.ts).
	const number = p.issue ?? p.origin?.issue;
	const i = issues.find((x) => x.number === number);
	if (!i) throw new Error(`No fixture issue #${number}`);
	const s = i.state;
	if (p.kind === "requested" || !s) return started(i, runs, p, repo);
	if (p.kind === "stop") { s.stopped = true; return; }
	if (event_type === "github-review") p.text = `review ${p.review} on PR #${p.pr} from ${p.reviewer}`;
	(s.thread ??= []).push({ from: "requester", text: `${p.author ?? p.reviewer} (${event_type === "github-review" ? "review" : "in console"}): ${p.kind === "approved" ? "approved" : p.text || "retry"}` });
	s.waiting = null; s.failed = null; s.stopped = false;
	i.min = 0;
	runs.unshift({ id: 9000 + runs.length, name: `factory #${number} ${event_type}`, status: "in_progress", min: 0 });
}

async function github(url: string, init: RequestInit = {}): Promise<Response> {
	const path = url.replace("https://api.github.com", "").split("?")[0] ?? "";
	// api.ts, projects.ts and setup-pr.ts send these bodies themselves, always as a JSON string.
	const body: GitHubBody | null = typeof init.body === "string" ? (JSON.parse(init.body) as GitHubBody) : null;
	const project = projectsGitHub(url, init, body as ProjectBody | null); // the same JSON, read for other fields
	if (project) return project;
	const v = body?.variables;
	const named = path === "/graphql" ? `${v?.owner}/${v?.name}` : /^\/repos\/([^/]+\/[^/]+)/.exec(path)?.[1];
	// Owner and name match without case, as on GitHub; a repository added through the flow has no tasks.
	const repo = Object.keys(DATA).find((k) => k.toLowerCase() === named?.toLowerCase()) ?? named;
	if (repo !== undefined && !DATA[repo] && isProject(repo)) DATA[repo] = { issues: [], runs: [] };
	const data = repo === undefined ? undefined : DATA[repo];
	if (repo === undefined || !data) return reply({ message: "Not Found" }, 404);
	const { issues, runs } = data;
	if (process.env.FIXTURES_BROKEN && repo === MARKY) return reply({ message: "Server Error" }, 502);
	if (path === "/graphql" && body?.query?.includes("reviewThreads"))
		return reply({ data: { repository: { pullRequest: { reviewThreads: { nodes: (repo === FEANOR && reviewThreads[String(v?.n)]) || [] } } } } });
	if (path === "/graphql" && body?.query?.includes("closedByPullRequestsReferences")) return stepIssues(body.query, issues);
	if (repo === FEANOR) {
		const pr = pullRequests(path, url);
		if (pr) return pr;
	}
	if (path === "/graphql")
		return reply({ data: { repository: { issues: { nodes: issues.map((i) => ({ number: i.number, title: i.title, url: `https://github.com/${repo}/issues/${i.number}`, updatedAt: ago(i.min), createdAt: i.createdAt, state: "OPEN", comments: { nodes: i.state ? [{ databaseId: i.number, body: writeState(i.state) }] : [] } })) } } } });
	if (path.endsWith("/issues") && init.method === "POST") {
		const number = Math.max(0, ...issues.map((i) => i.number)) + 1;
		issues.unshift({ number, title: body?.title ?? "", body: body?.body ?? "", createdAt: ago(0), min: 0, state: null });
		return reply({ number, html_url: `https://github.com/${repo}/issues/${number}` }, 201);
	}
	if (/\/issues\/\d+\/comments$/.test(path) && init.method === "POST") return reply({ id: 1, html_url: "https://github.com" }, 201);
	const asked = issues.find((i) => path.endsWith(`/issues/${i.number}`));
	if (asked) return reply({ title: asked.title, body: asked.body ?? "", html_url: `https://github.com/${repo}/issues/${asked.number}` });
	if (path.endsWith("/actions/runs")) return reply({ workflow_runs: runs.map((r) => asRun(r, repo)) });
	if (path.endsWith("/dispatches")) {
		// A dispatch body always has event_type and client_payload (api.ts).
		dispatched(data, repo, body as Dispatch);
		return reply("", 204);
	}
	const cancel = /runs\/(\d+)\/cancel$/.exec(path);
	if (cancel) {
		const r = runs.find((x) => x.id === Number(cancel[1]));
		if (!r) return reply({ message: "Not Found" }, 404);
		r.status = "completed"; r.conclusion = "cancelled";
		return reply("", 202);
	}
	const m = /\/contents\/\.factory\/?(.*)$/.exec(path);
	if (m) {
		const rel = m[1] ?? "";
		// As GitHub does: a path the repository doesn't have is a 404, and the relay reads Feanor's defaults.
		if (!FACTORY[repo] || !existsSync(join(root(repo), rel))) return reply({ message: "Not Found" }, 404);
		return /\.(md|yaml)$/.test(rel) ? reply(file(repo, rel)) : reply(ls(repo, rel));
	}
	return reply({ message: "not in fixtures" }, 404);
}

// Hosted-shaped: linked repositories in an in-memory D1 (the relay's migrations over node:sqlite)
// and a fake installation token. No relay, Cloudflare or GitHub App is involved. This standalone
// script is the only place a fake signed-in user exists: it signs a console session for
// FIXTURE_USER and adds it to every request, so the relay's own checks run.
const KEY = "fixtures";
const DB = d1();
await seedProjects(DB, KEY, !process.env.FIXTURES_NO_REPOS);
// Where the Linear tasks were asked, so an answer in the console is posted back there.
for (const [repo, { issues }] of Object.entries(DATA))
	for (const { number, state: s } of issues)
		if (s?.origin?.integration === "linear" && s.origin.ref)
			await saveOrigin(systemAccess("fixtures"), DB, { integration: "linear", repo, issue: number, ref: s.origin.ref, session: s.origin.session ?? null, thread: null, account: ORG });
if (!process.env.FIXTURES_EMPTY) {
	seedSteps(DB.raw);
	await seedDelivery();
}
// The activity log: `/api/activity` runs the relay's SQL (data/activity.ts) over these rows.
if (!process.env.FIXTURES_EMPTY) {
	const tasks = Object.entries(DATA).flatMap(([repo, { issues }]) =>
		issues.filter((i) => i.state).map((i) => ({
			repo,
			issue: i.number,
			ref: /\/issue\/([A-Z]+-\d+)/.exec(i.state?.request ?? "")?.[1] ?? (i.state?.origin?.integration === "linear" ? `JOP-${i.number}` : null),
			org: ORG,
			running: !i.state?.waiting && !i.state?.failed && !i.state?.done,
		})),
	);
	console.log(`Seeded ${seedActivity(DB.raw, tasks, ORG)} activity rows`);
}
// Run traces: the relay's own SQL and a bucket in memory (specs/run-traces.md).
const TRACES = fakeR2();
if (!process.env.FIXTURES_EMPTY) {
	await seedTraces(DB, TRACES);
	await seedReviews(DB);
}

/** #14's delivery steps, mirrored as Linear sub-issues. Only the first has started. */
async function seedDelivery(): Promise<void> {
	const access = systemAccess("fixtures");
	for (const [n, issue] of [15, 16, 17].entries()) {
		const title = feanorIssues.find((i) => i.number === issue)?.title ?? "";
		await addStepTask(access, DB, FEANOR, { parent_issue: 14, step: n + 1, issue, title, spec: "specs/pdf-export.md" });
		await saveOrigin(access, DB, { integration: "linear", repo: FEANOR, issue, ref: `l${issue}`, session: null, thread: null, account: ORG, url: `https://linear.app/jopgood/issue/JOP-${issue}/step-${n + 1}` });
		await setStepMirror(access, DB, FEANOR, issue, `l${issue}`);
	}
	await markStepStarted(access, DB, FEANOR, 15, Date.now() - 180 * 60_000);
}

/** Step traces for the seeded tasks, as the runner would post them to `/runner/trace`. */
function seedSteps(db: typeof DB.raw): void {
	const insert = db.prepare(
		`INSERT INTO steps (repo, issue, linear, stage, run_url, preset, worker, model, effort, budget_usd, cost_usd, started_at, duration_ms, result, questions, trace_id)
		VALUES (?, ?, ?, ?, ?, 'pipeline', ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
	);
	const steps: [string, number, string | null, string, number, string, string, string | null, number, number, number, string, number][] = [
		[FEANOR, 9, "l9", "triage", 901, "builder", "sonnet", null, 0.38, 22, 58_000, "spec", 0],
		[FEANOR, 9, "l9", "spec", 902, "builder", "opus", "high", 1.84, 15, 146_000, "wait", 1],
		[FEANOR, 7, null, "triage", 701, "builder", "sonnet", null, 0.21, 70, 41_000, "implement", 0],
		[FEANOR, 7, null, "implement", 702, "builder", "opus", "xhigh", 3.12, 63, 409_000, "failed", 0],
		[FEANOR, 10, "l10", "triage", 1001, "builder", "sonnet", null, 0.29, 1460, 52_000, "implement", 0],
		[FEANOR, 10, "l10", "implement", 1002, "builder", "opus", "high", 4.06, 1452, 871_000, "review", 0],
		[FEANOR, 10, "l10", "review", 1002, "reviewer", "opus", "high", 2.75, 1437, 330_000, "handoff", 0],
		[FEANOR, 10, "l10", "handoff", 1002, "foreman", "sonnet", null, 0.11, 1431, 24_000, "end", 0],
		// Older than the retention period, so its trace has been deleted.
		[FEANOR, 2, "l2", "triage", 201, "builder", "sonnet", null, 0.33, 40 * 1440, 47_000, "implement", 0],
		[MARKY, 3, "l3", "triage", 301, "builder", "sonnet", "medium", 0.44, 13, 93_000, "wait", 1],
	];
	const traced = new Set<string>();
	for (const [repo, issue, linearId, stage, runId, worker, model, effort, cost, min, ms, result, questions] of steps) {
		insert.run(repo.toLowerCase(), issue, linearId, stage, run(runId, repo), worker, model, effort, cost, ago(min), ms, result, questions, stepTraceIds[`${runId} ${stage}`] ?? null);
		// The state's running total is the sum of the task's steps, as the runner keeps it.
		const s = DATA[repo]?.issues.find((i) => i.number === issue)?.state;
		if (s) {
			if (!traced.has(`${repo}#${issue}`)) s.cost_usd = 0;
			traced.add(`${repo}#${issue}`);
			s.cost_usd = (s.cost_usd ?? 0) + cost;
		}
	}
}
const env: Env = {
	DB,
	...(process.env.FIXTURES_NO_IMAGES ? {} : { TRACES }),
	TOKEN_ENCRYPTION_KEY: KEY,
	GITHUB_APP_ID: "1",
	GITHUB_APP_SLUG: "feanor-fixtures",
	GITHUB_APP_PRIVATE_KEY: appPrivateKey(),
	TEMPLATE_TOKEN: "fixture",
	// Linear is set up, so its rows get their labels through the integration's describe (/api/activity).
	LINEAR_CLIENT_ID: "fixture",
};
const signedIn = (await consoleCookie(env, { login: process.env.FIXTURE_USER ?? "james", id: 1, token: "fixture-user" })).split(";")[0] ?? "";
const session = readConsoleSession(env, new Request("http://fixtures/", { headers: { cookie: signedIn } }));
if (!session) throw new Error("The fixture session didn't verify.");
const sessionCookie = process.env.FIXTURES_NO_LINEAR ? signedIn : (consoleCookieWithOrg(env, session, ORG).split(";")[0] ?? "");

// setup-pr.ts and the Linear client call the global fetch: send GitHub and Linear to the fakes.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
	const url = input instanceof Request ? input.url : String(input);
	if (url.startsWith("https://api.github.com/")) return github(url, init);
	if (url.startsWith("https://api.linear.app/")) return linear(typeof init?.body === "string" ? init.body : "");
	return realFetch(input, init);
};
const auth: AuthFn = async (_env, _access, repo) => ({ repo, token: "fixture" });
const port = Number(process.env.PORT ?? 8787);
createServer(async (req, res) => {
	const chunks: Buffer[] = [];
	for await (const c of req) chunks.push(c as Buffer); // a request without setEncoding yields Buffers
	const body = chunks.length ? new Uint8Array(Buffer.concat(chunks)) : undefined;
	// The fixtures' own check: the secret route gets only the sealed body's three fields.
	if (req.method === "PUT" && /^\/api\/projects\/[^/]+\/[^/]+\/secret$/.test(req.url ?? "")) {
		const problem = secretBodyProblem(body ? Buffer.from(body).toString("utf8") : "");
		if (problem) {
			console.error(`fixtures: FAILED CHECK: ${problem}`);
			res.writeHead(400, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: `Fixture check failed: ${problem}.` }));
			return;
		}
	}
	const headers = new Headers();
	for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
	headers.set("cookie", sessionCookie);
	const r = await handleApi(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body }), env, github, auth);
	res.writeHead(r.status, Object.fromEntries(r.headers));
	// As bytes: a transcript is gzipped.
	res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`Fixture API on http://localhost:${port}`));
