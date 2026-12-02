// Fixture API for the console: the real relay API (.factory/relay/src/api.js)
// running against a fake GitHub with seeded tasks, so every view can be shown
// and every action tried without a token or real runs.
//
//   pnpm fixtures        # serves http://localhost:8787, then `pnpm dev`
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { handleApi } from "../../.factory/relay/src/api.js";
import { writeState } from "../../.factory/runner/state.mjs";

const FACTORY = join(fileURLToPath(import.meta.url), "../../../.factory");
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const run = (n) => `https://github.com/Jopgood/feanor/actions/runs/${n}`;

const state = (o) => ({ outputs: {}, runs: [], thread: [], cost_usd: 1.2, waiting: null, ...o });
const issues = process.env.FIXTURES_EMPTY ? [] : [
	{
		number: 9,
		title: "1px border gap where the tab bar meets the sidebar",
		min: 4,
		state: state({
			issue: 9, linear: "l9", next: "spec", waiting: "spec",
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
			issue: 7, next: "implement", waiting: "implement", request: "author: @ada\ntitle: Pasting into the link popover",
			failed: { stage: "implement", error: "The `implement` stage did not finish cleanly. Reply here to retry it.\n\nClaude Code exited with status 1: tests failed in link-popover.test.ts." },
			outputs: { triage: { goal: "Change" } }, runs: [{ url: run(701), stage: "triage" }, { url: run(702), stage: "implement" }],
			thread: [{ from: "factory/triage", text: "Reproduced with a failing test." }],
		}),
	},
	{
		number: 10, title: "Opening a comment thread replaces the note with an error", min: 1440,
		state: state({
			issue: 10, linear: "l10", done: true, next: "end", request: "author: James\nURL: https://linear.app/jopgood/issue/JOP-10/x",
			outputs: { triage: { goal: "Change" }, implement: { pr: "https://github.com/Jopgood/feanor/pull/12" }, handoff: {} },
			runs: [{ url: run(1001), stage: "triage" }, { url: run(1002), stage: "implement" }],
			thread: [{ from: "factory/handoff", text: "Delivered: **PR #12** is ready for review." }],
		}),
	},
	{
		number: 2, title: 'Add "Copy folder path" to sidebar folder menus', min: 2880,
		state: state({
			issue: 2, linear: "l2", done: true, next: "end", request: "author: James",
			outputs: { triage: { goal: "Change" } }, runs: [{ url: run(201), stage: "triage" }],
			thread: [{ from: "factory/handoff", text: "Delivered." }],
		}),
	},
];

const runs = process.env.FIXTURES_EMPTY ? [] : [
	{ id: 802, name: "factory #8 linear-comment", status: "in_progress", min: 9 },
	{ id: 902, name: "factory #9 linear-comment", status: "completed", conclusion: "success", min: 14, secs: 148 },
	{ id: 901, name: "factory #9 linear-issue", status: "completed", conclusion: "success", min: 22, secs: 61 },
	{ id: 702, name: "factory #7 linear-comment", status: "completed", conclusion: "failure", min: 62, secs: 412 },
	{ id: 1002, name: "factory #10 linear-comment", status: "completed", conclusion: "success", min: 1450, secs: 933 },
	{ id: 500, name: "factory #- schedule", status: "completed", conclusion: "skipped", min: 30, secs: 3 },
];

const asRun = (r) => ({
	id: r.id, name: r.name, status: r.status, conclusion: r.conclusion ?? null, event: "repository_dispatch",
	html_url: run(r.id), created_at: ago(r.min), run_started_at: ago(r.min),
	updated_at: new Date(Date.now() - r.min * 60_000 + (r.secs ?? 0) * 1000).toISOString(),
});

const reply = (data, status = 200) => ({ ok: status < 400, status, json: async () => data, text: async () => (typeof data === "string" ? data : JSON.stringify(data)) });
const file = (p) => readFileSync(join(FACTORY, p), "utf8");
const ls = (p) => readdirSync(join(FACTORY, p), { withFileTypes: true }).map((d) => ({ name: d.name, type: d.isDirectory() ? "dir" : "file" }));

// What the runner would do with each console event, in miniature.
function dispatched({ event_type, client_payload: p }) {
	const i = issues.find((x) => x.number === p.issue);
	const s = i.state;
	if (event_type === "console-stop") { s.stopped = true; return; }
	s.thread.push({ from: "requester", text: `${p.actor} (in console): ${event_type === "console-approve" ? "approved" : (p.text ?? "retry")}` });
	s.waiting = null; s.failed = null; s.stopped = false;
	i.min = 0;
	runs.unshift({ id: 9000 + runs.length, name: `factory #${p.issue} ${event_type}`, status: "in_progress", min: 0 });
}

async function github(url, init = {}) {
	const path = url.replace("https://api.github.com", "").split("?")[0];
	if (path === "/graphql")
		return reply({ data: { repository: { issues: { nodes: issues.map((i) => ({ number: i.number, title: i.title, url: `https://github.com/Jopgood/feanor/issues/${i.number}`, updatedAt: ago(i.min), comments: { nodes: [{ databaseId: i.number, body: writeState(i.state) }] } })) } } } });
	if (path.includes("/actions/workflows/")) return reply({ workflow_runs: runs.map(asRun) });
	if (path.endsWith("/dispatches")) { dispatched(JSON.parse(init.body)); return reply("", 204); }
	const cancel = /runs\/(\d+)\/cancel$/.exec(path);
	if (cancel) { const r = runs.find((x) => x.id === Number(cancel[1])); r.status = "completed"; r.conclusion = "cancelled"; return reply("", 202); }
	const m = /\/contents\/\.factory\/?(.*)$/.exec(path);
	if (m) return /\.(md|yaml)$/.test(m[1]) ? reply(file(m[1])) : reply(ls(m[1]));
	return reply({ message: "not in fixtures" }, 404);
}

// Hosted-shaped: one linked repository (the first-linked fallback picks it), and a
// fake installation token. No relay, D1 or GitHub App is involved.
const linked = ["Jopgood/feanor"];
const DB = {
	prepare: (sql) => {
		const find = (want) => linked.find((r) => !want || r.toLowerCase() === want);
		const row = (want) => (find(want) ? { repo: find(want) } : null);
		return { first: async () => row(), bind: (want) => ({ first: async () => row(want) }) };
	},
};
const env = { DB, CONSOLE_USER: process.env.CONSOLE_USER ?? "James" };
const auth = async (_env, repo) => ({ repo, token: "fixture" });
const port = Number(process.env.PORT ?? 8787);
createServer(async (req, res) => {
	const chunks = [];
	for await (const c of req) chunks.push(c);
	const body = chunks.length ? Buffer.concat(chunks) : undefined;
	const r = await handleApi(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, body }), env, github, auth);
	res.writeHead(r.status, Object.fromEntries(r.headers));
	res.end(await r.text());
}).listen(port, () => console.log(`Fixture API on http://localhost:${port}`));
