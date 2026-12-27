// Seeded run traces (specs/run-traces.md): transcripts written here in `claude`'s own format, turned
// into spans by the runner's `buildSpans` and stored with the relay's SQL, so the trace page reads what
// a real run would leave. There is one with a nested subagent, images and a long file; one that failed;
// one that was interrupted, with costs that couldn't be read; one whose full content isn't stored; and
// one that has expired, which only its step remembers.
import { gzipSync } from "node:zlib";
import { INSERT_ACTIVITY } from "../../.factory/relay/src/data/activity.ts";
import { runAccess } from "../../.factory/relay/src/data/access.ts";
import { saveTrace, setTranscript } from "../../.factory/relay/src/data/traces.ts";
import { ACTIVITY_COLUMNS, activityRow, checkEntry } from "../../.factory/relay/src/log.ts";
import type { FakeD1, FakeR2 } from "../../.factory/relay/src/testing.ts";
import { buildSpans } from "../../.factory/runner/spans.ts";
import type { ApiRequest } from "../../.factory/runner/schemas/trace.ts";
import type { ActivityEntry } from "../../.factory/relay/src/types/activity.ts";
import type { FixtureCall, FixtureTrace, FixtureTurn } from "./types/fixtures.ts";

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** The trace of each seeded step that has one, by its run and stage. The expired one is never stored. */
export const stepTraceIds: Record<string, string> = {
	"902 spec": id(902),
	"702 implement": id(702),
	"1002 implement": id(1002),
	"1002 review": id(1004),
	"1002 handoff": id(1003),
	"201 triage": id(201),
};

/** Writes a transcript, and the telemetry that goes with it, on a clock that runs `scale` times as fast. */
class Script {
	lines: unknown[] = [];
	requests: ApiRequest[] = [];
	now: number;
	model: string;
	scale: number;
	cost = 0;
	#n = 0;

	constructor(start: number, model: string, scale: number) {
		this.now = start;
		this.model = model;
		this.scale = scale;
	}

	/** `secs` later, before the scale. */
	wait(secs: number): this {
		this.now += Math.round(secs * 1000 * this.scale);
		return this;
	}

	at(): string {
		return new Date(this.now).toISOString();
	}

	prompt(prompt: string): this {
		this.lines.push({ type: "feanor.stage", written_at: this.at(), prompt, worker: "builder", model: this.model, effort: "high" });
		return this;
	}

	/** One API request and its message: thinking, text and tool calls. `in` is the subagent it is in. */
	turn(t: FixtureTurn): this {
		const n = ++this.#n;
		this.wait(t.secs);
		const tokens = { input_tokens: 40 + n * 7, cache_read_tokens: 18_000 + n * 2_600, cache_write_tokens: 1_200 + n * 130 };
		const model = t.model ?? this.model;
		if (!t.unmetered) {
			this.cost += t.cost;
			this.requests.push({ sequence: n, request_id: `req_${n}`, ended_at: this.now, duration_ms: Math.round(t.secs * 1000 * this.scale), ...tokens, output_tokens: Math.round(t.secs * 62), cost_usd: t.cost });
		}
		const content = [
			...(t.thinking ? [{ type: "thinking", thinking: t.thinking }] : []),
			...(t.text ? [{ type: "text", text: t.text }] : []),
			...(t.calls ?? []).map((c: FixtureCall) => ({ type: "tool_use", id: c.id, name: c.name, input: c.input })),
		];
		this.lines.push({
			type: "assistant", timestamp: this.at(), parent_tool_use_id: t.in ?? null, request_id: `req_${n}`,
			message: { id: `msg_${n}`, model, content, usage: { input_tokens: tokens.input_tokens, cache_read_input_tokens: tokens.cache_read_tokens, cache_creation_input_tokens: tokens.cache_write_tokens } },
		});
		return this;
	}

	/** A tool call's result, `secs` after what came before it. */
	result(call: string, content: unknown, { secs = 0.4, error = false, parent = null }: { secs?: number; error?: boolean; parent?: string | null } = {}): this {
		this.wait(secs);
		this.lines.push({ type: "user", timestamp: this.at(), parent_tool_use_id: parent, message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content, is_error: error }] } });
		return this;
	}

	end(result: string, cost: number): this {
		this.lines.push({ type: "result", subtype: "success", written_at: this.at(), result, total_cost_usd: cost });
		return this;
	}
}

// A small PNG of a page and an SVG: the first is shown, the second only named.
const PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAKAAAABaCAIAAACwpMoFAAAA80lEQVR42u3YwQnAIBREQe+WaqnpQgS7iGnAQMCDUeexFTgX+SGmyzZe8ASADbABNsAG2AAbYMAG2AAbYANsQ8DtvVLq4WvrB/hgYAEWYAEWYAGe0Z3zzwcYsHYFdugADBgwYMCAfbJ8sgADBgxYgAUYMGDAgAE7dDh0AAYMGDBgnyyfLMCAAQMGDBgwYMCABVgOHQ4dgAEDBgwYsE+WT5YACzBgwIABAwYMGDBghw6XLMCAAQMG7JPlkwUYMGDAgAELsAADBgzYocOhAzBgwIABu0ULMGDAgAEDBqzPAQYswFoS2KEDMGDAgAED9skSYPV6ACtYa1BEMBUrAAAAAElFTkSuQmCC";
const image = (media_type: string, data: string) => ({ type: "image", source: { type: "base64", media_type, data } });

/** A test log over 100 KB, to show the cut. */
const longLog = Array.from({ length: 2600 }, (_, i) => `ok ${i + 1} - note ${String(i).padStart(4, "0")} keeps its comment thread open`).join("\n");

const NOTE_VIEW = `export function NoteView({ note }: { note: Note }) {
	const thread = useThread(note.id);
	if (thread.error) return <ErrorState error={thread.error} />;
	return <Editor value={note.body} aside={<Thread thread={thread} />} />;
}
`;

const TRACES: FixtureTrace[] = [
	{
		id: id(1002), repo: "Jopgood/feanor", issue: 10, runId: 1002, stage: "implement", model: "opus", min: 1452, ms: 871_000, cost: 4.06, status: "ok",
		write: (s, total) =>
			s
				.prompt("# Implement\n\nImplement the change as described, then verify it.\n\nRequest: JOP-10 Opening a comment thread replaces the note with an error.\n\n<b>This is shown as text</b>, <script>alert('never run')</script> included.")
				.turn({ secs: 14, cost: 0.21, thinking: "The note's view returns the error state for the whole page when the thread fails. I need to see where the thread is loaded.", text: "I'll look at how the note loads its comment thread.", calls: [{ id: "t1", name: "Grep", input: { pattern: "useThread", path: "src" } }, { id: "t2", name: "Read", input: { file_path: "/home/runner/work/notes/src/NoteView.tsx" } }] })
				.result("t1", "src/NoteView.tsx:12\nsrc/Thread.tsx:8\nsrc/hooks/use-thread.ts:3")
				.result("t2", NOTE_VIEW, { secs: 0.2 })
				.turn({ secs: 9, cost: 0.18, text: "Before I change it, a subagent can check every other place that shows a thread.", calls: [{ id: "a1", name: "Agent", input: { description: "Find other thread callers", subagent_type: "Explore", prompt: "List every component that renders a comment thread, and what each does when it fails to load. Report file paths." } }] })
				.turn({ in: "a1", model: "claude-sonnet-5-6", secs: 11, cost: 0.05, text: "I'll search, and hand the server side to another agent.", calls: [{ id: "t3", name: "Bash", input: { command: "grep -rn \"<Thread\" src | sort", description: "Find thread components" } }, { id: "a2", name: "Agent", input: { description: "Check the thread API's errors", subagent_type: "Explore", prompt: "Which errors can GET /threads/:id answer with, and when?" } }] })
				.result("t3", "src/NoteView.tsx:15\nsrc/SharedNote.tsx:31\nsrc/Inbox.tsx:77", { parent: "a1" })
				.turn({ in: "a2", model: "claude-haiku-5-5", secs: 13, cost: 0.02, calls: [{ id: "t4", name: "Read", input: { file_path: "/home/runner/work/notes/server/threads.ts" } }] })
				.result("t4", "Exit code 1\nFile does not exist: server/threads.ts", { parent: "a2", error: true })
				.turn({ in: "a2", model: "claude-haiku-5-5", secs: 10, cost: 0.02, text: "The route moved to the API folder.", calls: [{ id: "t5", name: "Grep", input: { pattern: "threads/:id", path: "server" } }] })
				.result("t5", "server/api/threads.ts:14: router.get('/threads/:id', …)", { parent: "a2" })
				.turn({ in: "a2", model: "claude-haiku-5-5", secs: 12, cost: 0.03, text: "It answers 404 for a deleted thread and 403 for a private one." })
				.result("a2", [{ type: "text", text: "GET /threads/:id answers 404 for a deleted thread and 403 for a private one (server/api/threads.ts:14)." }], { parent: "a1" })
				.turn({ in: "a1", model: "claude-sonnet-5-6", secs: 16, cost: 0.06, text: "Three components render a thread. Only NoteView replaces the page." })
				.result("a1", [{ type: "text", text: "Three components render a thread:\n\n- src/NoteView.tsx:15 replaces the whole note with the error\n- src/SharedNote.tsx:31 shows the error in the thread\n- src/Inbox.tsx:77 hides the thread\n\nThe API answers 404 for a deleted thread and 403 for a private one." }])
				.turn({ secs: 38, cost: 1.2, text: "Only NoteView is wrong. The error belongs in the thread's place.", calls: [{ id: "t6", name: "Edit", input: { file_path: "/home/runner/work/notes/src/NoteView.tsx", old_string: "	if (thread.error) return <ErrorState error={thread.error} />;\n", new_string: "" } }] })
				.result("t6", "The file src/NoteView.tsx has been updated.")
				.turn({ secs: 12, cost: 0.31, calls: [{ id: "t7", name: "Bash", input: { command: "pnpm test", description: "Run the tests" } }] })
				.result("t7", longLog, { secs: 64 })
				.turn({ secs: 15, cost: 0.4, text: "All green. Now the app itself.", calls: [{ id: "t8", name: "mcp__browser__screenshot", input: { url: "http://localhost:5173/notes/4", width: 1280 } }] })
				.result("t8", [{ type: "text", text: "Took 3 screenshots." }, image("image/png", PNG), image("image/svg+xml", "PHN2Zy8+"), image("image/png", "[removed: image/png, 48213 bytes]")], { secs: 6 })
				.turn({ secs: 24, cost: 1.1, text: "The note stays, with the error where the thread was. Opening the pull request.", calls: [{ id: "t9", name: "Bash", input: { command: "gh pr create --title 'JOP-10 Opening a comment thread keeps the note' --body-file pr.md", description: "Open the pull request" } }] })
				.result("t9", "https://github.com/Jopgood/feanor/pull/12", { secs: 3 })
				.turn({ secs: 11, cost: 0.36, text: "PR #12 keeps the note when its thread fails to load." })
				.end("PR #12 keeps the note when its thread fails to load.", total),
	},
	{
		id: id(1004), repo: "Jopgood/feanor", issue: 10, runId: 1002, stage: "review", model: "opus", min: 1437, ms: 330_000, cost: 2.75, status: "ok",
		write: (s, total) =>
			s
				.prompt("# Review\n\nReview pull request #12.")
				.turn({ secs: 30, cost: 1.3, text: "I'll read the diff, then the code around it.", calls: [{ id: "r1", name: "Bash", input: { command: "git diff origin/main...HEAD", description: "Read the diff" } }] })
				.result("r1", "src/NoteView.tsx | 4 ++--\nsrc/hooks/use-thread.ts | 9 +++++----")
				.turn({ secs: 60, cost: 1.4, text: "Four bugs are confirmed." })
				.end("Four bugs are confirmed.", total),
	},
	{
		id: id(1003), repo: "Jopgood/feanor", issue: 10, runId: 1002, stage: "handoff", model: "sonnet", min: 1431, ms: 24_000, cost: 0.11, status: "ok",
		write: (s, total) =>
			s
				.prompt("# Handoff\n\nTell the requester what was delivered.")
				.turn({ secs: 6, cost: 0.05, calls: [{ id: "h1", name: "Bash", input: { command: "gh pr view 12 --json title,state", description: "Read the pull request" } }] })
				.result("h1", '{"title":"JOP-10 Opening a comment thread keeps the note","state":"OPEN"}')
				.turn({ secs: 7, cost: 0.05, text: "Delivered: **PR #12** is ready for review." })
				.end("Delivered: **PR #12** is ready for review.", total),
	},
	{
		id: id(702), repo: "Jopgood/feanor", issue: 7, runId: 702, stage: "implement", model: "opus", min: 63, ms: 409_000, cost: 3.12, status: "failed",
		write: (s, total) =>
			s
				.prompt("# Implement\n\nRequest: Pasting into the link popover duplicates the autofilled URL.")
				.turn({ secs: 18, cost: 0.5, text: "The popover fills the URL from the clipboard, then the paste adds it again.", calls: [{ id: "f1", name: "Edit", input: { file_path: "/home/runner/work/notes/src/link-popover.ts", old_string: "input.value += text", new_string: "input.value = text" } }] })
				.result("f1", "The file src/link-popover.ts has been updated.")
				.turn({ secs: 9, cost: 0.4, calls: [{ id: "f2", name: "Bash", input: { command: "pnpm test link-popover", description: "Run the popover tests" } }] })
				.result("f2", "Exit code 1\nnot ok 3 - a paste into a filled field keeps the caret\n  expected: 'https://a.example'\n  actual:   ''", { secs: 31, error: true })
				.turn({ secs: 42, cost: 1.1, thinking: "The field is cleared before the paste event reads it.", text: "The caret test fails: the field is cleared too early.", calls: [{ id: "f3", name: "Bash", input: { command: "pnpm test link-popover", description: "Run the popover tests again" } }] })
				.result("f3", "Exit code 1\nnot ok 3 - a paste into a filled field keeps the caret", { secs: 29, error: true })
				.turn({ secs: 20, cost: 1.0, text: "The tests still fail in link-popover.test.ts." })
				.end("Claude Code exited with status 1: tests failed in link-popover.test.ts.", total),
	},
	{
		id: id(902), repo: "Jopgood/feanor", issue: 9, runId: 902, stage: "spec", model: "opus", min: 15, ms: 146_000, cost: 1.84, status: "ok", noTranscript: true,
		write: (s, total) =>
			s
				.prompt("# Spec\n\nWrite the spec for: 1px border gap where the tab bar meets the sidebar.")
				.turn({ secs: 20, cost: 0.7, text: "Both borders draw, a pixel apart.", calls: [{ id: "s1", name: "Read", input: { file_path: "/home/runner/work/feanor/console/src/index.css" } }] })
				.result("s1", ":root {\n\t--border: #e4e4e7;\n\t--sidebar-border: #e4e4e7;\n}")
				.turn({ secs: 50, cost: 1.1, text: "The spec is in a draft PR. One question: should the sidebar border own the seam, or the tab bar?" })
				.end("The spec is in a draft PR.", total),
	},
	{
		// An earlier run of a task that is running again. It was stopped, so it has no step.
		id: id(800), repo: "Jopgood/feanor", issue: 8, runId: 800, stage: "implement", model: "opus", min: 38, ms: 97_000, cost: 0, status: "interrupted",
		write: (s) =>
			s
				.prompt("# Implement\n\nRequest: Right-click an image to copy it.")
				.turn({ secs: 12, cost: 0.24, text: "I'll add Copy image to the context menu.", calls: [{ id: "i1", name: "Read", input: { file_path: "/home/runner/work/notes/src/ContextMenu.tsx" } }] })
				.result("i1", "export const items = [\"Cut\", \"Copy\", \"Paste\"];")
				.turn({ secs: 15, cost: 0, unmetered: true, text: "The browser's clipboard needs a PNG, so I'll check the formats first.", calls: [{ id: "i2", name: "Bash", input: { command: "pnpm test clipboard --watch", description: "Watch the clipboard tests" } }] })
				.wait(40),
	},
];

/** Writes a trace's script so that it takes `ms`, whatever its own times add up to. */
function written(t: FixtureTrace, start: number): Script {
	const once = new Script(start, t.model, 1);
	t.write(once, t.cost);
	const script = new Script(start, t.model, t.ms / (once.now - start));
	t.write(script, t.cost);
	return script;
}

/** Stores every trace and its transcript, and a `stage.finished` activity row for each stage that ended. */
export async function seedTraces(db: FakeD1, bucket: FakeR2, now: number = Date.now()): Promise<void> {
	const insert = db.raw.prepare(INSERT_ACTIVITY);
	for (const t of TRACES) {
		const start = now - t.min * 60_000;
		const s = written(t, start);
		const run_id = String(t.runId);
		const header = { id: t.id, issue: t.issue, run_id, stage: t.stage, model: t.model, started_at: start, images: true, ended_at: start + t.ms, ...(t.status === "interrupted" ? {} : { status: t.status }) };
		const access = runAccess({ repo: t.repo, runId: run_id });
		if (!(await saveTrace(access, db, t.repo, run_id, buildSpans(header, s.lines, s.requests), start + t.ms))) throw new Error(`fixture trace ${t.id} is there twice`);
		if (!t.noTranscript) {
			const gz = gzipSync(s.lines.map((l) => JSON.stringify(l)).join("\n"));
			bucket.objects.set(`traces/${t.repo.toLowerCase()}/${t.id}.jsonl.gz`, gz);
			await setTranscript(access, db, t.repo, t.id, gz.length);
		}
		if (t.status === "interrupted") continue;
		const failed = t.status === "failed";
		const entry: ActivityEntry = {
			repo: t.repo, issue: t.issue, run_id, stage: t.stage, level: failed ? "error" : "info", source: "runner", kind: "stage.finished", outcome: t.status,
			duration_ms: t.ms, cost_usd: t.cost, message: `Stage ${t.stage} ${failed ? "failed" : "finished"}`, data: { result: t.status, model: t.model },
		};
		const checked = checkEntry(entry);
		if (!checked.ok) throw new Error(`fixture trace activity: ${checked.error}`);
		const row = activityRow(entry, checked.data, start + t.ms);
		insert.run(...ACTIVITY_COLUMNS.map((c) => row[c]));
	}
}
