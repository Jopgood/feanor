// Step 2 of specs/integrations.md, Validation: old saved states map into `origin`, every dispatch type
// resolves to the same task, and a task started before the change resumes after it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPrompt, dispatchedEvent, eventTask, resolveTask } from "./run-stage.ts";
import type { FactoryEventPayload } from "./schemas/factory-event.ts";
import { SchemaError } from "./schemas/parse.ts";
import type { OriginItem } from "./schemas/relay.ts";
import type { TaskState } from "./schemas/state.ts";
import { readState, STATE_MARKER } from "./state.ts";
import { runStage } from "./testing.ts";
import type { Definition } from "./types/definition.ts";

const FILE = "https://uploads.linear.app/a/b.png";
const linear = { integration: "linear", displayName: "Linear", can: { converse: true, reread: true, steps: true }, ref: "lin-uuid", session: "s1", thread: null };

/** A comment as a runner from before `origin` wrote it. */
const oldComment = (fields: object) => `${STATE_MARKER}${JSON.stringify(fields)}-->\n_Feanor task state._`;
const oldState = {
	issue: 7, linear: "lin-uuid", linearDescription: "D", agentSession: "s1", linearThread: null,
	request: `Requested by Ann in a Linear agent session:\n\nsee ${FILE}\n\nURL: https://linear.app/x/issue/JOP-1/t`,
	next: "bare", waiting: "bare", outputs: {}, thread: [{ from: "factory/bare", text: "Which one?" }], cost_usd: 1, runs: [], done: false,
};
const read = (fields: object) => readState([{ id: 1, body: oldComment(fields) }])?.state;

test("readState maps an old saved state into origin, and drops the fields it replaces", () => {
	const { linear: _l, linearDescription: _d, agentSession: _s, linearThread: _t, ...rest } = oldState;
	assert.deepEqual(read(oldState), { ...rest, origin: { ...linear, description: "D", attachments: [FILE] } });
	// Before descriptions and sessions were stored, and with a thread.
	assert.deepEqual(read({ issue: 7, linear: "l", linearThread: "c1", request: "r" })?.origin, { ...linear, ref: "l", session: null, thread: "c1" });
	// A GitHub task has nothing to map, with or without the empty fields.
	assert.deepEqual(read({ issue: 7, linear: null, agentSession: null, linearThread: null, next: "x" }), { issue: 7, next: "x" });
	assert.deepEqual(read({ issue: 7, next: "x" }), { issue: 7, next: "x" });
	// A state that has an origin keeps it.
	assert.deepEqual(read({ issue: 7, linear: "old", origin: { ...linear, integration: "slack" } })?.origin?.integration, "slack");
});

const none: Pick<Definition, "automation"> = { automation: () => ({ meta: { enabled: false }, body: "" }) };
const resolve = (action: string, client_payload: unknown) => resolveTask({ action, client_payload }, "repository_dispatch", none);
const item = { label: "JOP-1", url: "https://linear.app/x/issue/JOP-1/t", title: "T", description: `D ${FILE}`, author: "Cy" };
const event = (over: Partial<FactoryEventPayload> = {}): FactoryEventPayload => ({
	issue: 7, kind: "requested", origin: { ...linear, issue: 7 }, via: null, author: "Ann", text: "go", attachments: [FILE], item, ...over,
});

test("factory-event and linear-agent resolve to the same task", () => {
	const old = (action: string, reply: string) => ({
		issue: 7, session: "s1", action, author: "Ann", reply,
		linear: { id: "lin-uuid", identifier: "JOP-1", url: item.url, title: "T", description: item.description, creator: "Cy" },
	});
	const task = resolve("factory-event", event());
	assert.deepEqual(resolve("linear-agent", old("created", "go")), task);
	assert.deepEqual(resolve("linear-agent", old("prompted", "yes")), resolve("factory-event", event({ kind: "replied", text: "yes" })));
	// Assigned with nothing written: the item is the request.
	assert.deepEqual(resolve("linear-agent", old("created", "")), resolve("factory-event", event({ text: "" })));
	assert.equal(resolve("factory-event", event({ text: "" }))?.reply, `Ann (in Linear): ${item.description}`);
	assert.deepEqual(task?.origin, { ...linear, description: item.description, attachments: [FILE] });
	assert.equal(task?.reply, "Ann (in Linear): go");
	assert.equal(task?.mention, true);
	assert.match(task?.request ?? "", /^Requested by Ann in Linear:\n\ngo\n\nURL: https:\/\/linear\.app\/x\/issue\/JOP-1\/t\n[^\n]*\/issues\/7\ntitle: JOP-1 T\ndescription:\nD /);
});

test("factory-event and console-* resolve to the same task, which keeps the origin it has", () => {
	const now = (kind: FactoryEventPayload["kind"], text = "") => resolve("factory-event", event({ kind, text, via: "console", author: "james", attachments: [], item: null }));
	const p = { issue: 7, actor: "james" };
	assert.deepEqual(resolve("console-reply", { ...p, text: "hi" }), now("replied", "hi"));
	assert.deepEqual(resolve("console-approve", p), now("approved"));
	assert.deepEqual(resolve("console-retry", p), now("retry"));
	assert.deepEqual(resolve("console-stop", p), now("stop"));
	assert.deepEqual(now("replied", "hi"), { issue: 7, actor: "james", reply: "james (in console): hi", mention: true });
	assert.equal(now("approved")?.reply, "james (in console): approved");
	// A stop's payload names its issue only in the origin.
	const { issue: _, ...stop } = event({ kind: "stop", item: null });
	assert.deepEqual(resolve("factory-event", stop), { issue: 7, stop: true, actor: "Ann" });
	// A step started in the console is a new task: its item comes with where it talks.
	const step = resolve("factory-event", event({ via: "console", author: "james", text: "", attachments: [] }));
	assert.deepEqual(step?.origin, { ...linear, description: item.description });
	assert.match(step?.request ?? "", /^Requested by james in console:\n\nD /);
	// Saying nothing, or by nobody, asks for nothing.
	assert.equal(now("replied", "  "), null);
	assert.equal(resolve("factory-event", event({ author: " " })), null);
});

test("a GitHub origin is the tracking issue, whatever the relay says it can do; a payload of the wrong shape is an error", () => {
	const github = { ...linear, integration: "github", displayName: "GitHub", ref: "7", session: null, issue: 7 };
	const asked = dispatchedEvent("factory-event", event({ origin: github, attachments: [], item: null }));
	assert.deepEqual(asked && eventTask(asked)?.origin, { integration: "github", ref: "7", session: null, thread: null });
	assert.throws(() => resolve("factory-event", { issue: 7 }), SchemaError);
	assert.throws(() => resolve("factory-event", event({ origin: { ...linear, issue: 7, integration: "$(x)" } })), SchemaError);
});

test("the prompt names the origin, only when it can converse", () => {
	const def: Definition = { factory: {}, automation: none.automation, worker: () => ({ meta: {}, body: "" }), prompt: () => "Do it." };
	const prompt = (origin: TaskState["origin"]) => buildPrompt(def, "spec", { to: "end" }, { issue: 7, ...(origin && { origin }) }, [{ url: FILE, path: "/tmp/x.png" }]);
	const slack = prompt({ ...linear, integration: "slack", displayName: "Slack" });
	assert.match(slack, /The requester follows this task in Slack: your `message` is posted there/);
	assert.match(slack, /## Slack attachments\n\nImages and files attached in Slack,/);
	assert.doesNotMatch(slack, /Linear/);
	assert.match(prompt(linear), /The requester follows this task in Linear:/);
	for (const quiet of [undefined, { integration: "github", ref: "7" }, { ...linear, can: { converse: false } }]) assert.doesNotMatch(prompt(quiet), /The requester follows this task/);
});

const now: OriginItem = { id: "lin-uuid", identifier: "JOP-1", title: "T", description: "D, edited", url: item.url, status: "In Progress", comments: [], attachments: [] };

test("a Linear task saved before the change resumes on a factory-event, and answers in its session", async (t) => {
	const r = await runStage(t, { action: "factory-event", payload: event({ kind: "replied", text: "the first", origin: { ...linear, session: "s2", issue: 7 } }), state: oldComment(oldState), item: now });
	assert.equal(r.code, 0, r.log);
	assert.equal(r.prompts.length, 1, r.log);
	const [prompt = ""] = r.prompts;
	assert.match(prompt, /Which one\?[\s\S]*Ann \(in Linear\): the first/);
	assert.match(prompt, /The requester follows this task in Linear:/);
	assert.match(prompt, /\*\*The description has changed since this task started\.\*\*/, "the old baseline is kept");
	assert.deepEqual(r.items, ["/runner/issue?integration=linear&id=lin-uuid"]);
	// The answer goes to the session, not to a GitHub comment.
	const said = r.posts.filter((p) => p.url === "/runner/activity" && "type" in p.body);
	assert.deepEqual(said.map((p) => p.body), [{ issue: 7, type: "response", body: "ok" }]);
	assert.deepEqual(r.comments, []);
	// The step record still names the Linear issue, and the state is saved in the new shape.
	assert.equal(r.posts.find((p) => p.url === "/runner/trace")?.body.linear, "lin-uuid");
	const last = readState([{ id: 1, body: r.states.at(-1) ?? "" }])?.state;
	assert.equal(last?.done, true);
	assert.deepEqual(last?.origin, { ...linear, session: "s2", description: "D", attachments: [FILE] });
	assert.doesNotMatch(r.states.at(-1) ?? "", /agentSession|linearThread|linearDescription/);
});

test("a saved GitHub task resumes from the console, and answers on its tracking issue", async (t) => {
	const { linear: _l, linearDescription: _d, agentSession: _s, linearThread: _t, ...rest } = oldState;
	const github = { integration: "github", displayName: "GitHub", can: { converse: true, reread: false, steps: true }, ref: "7", session: null, thread: null, issue: 7 };
	const r = await runStage(t, { action: "factory-event", payload: event({ kind: "approved", via: "console", author: "james", text: "", attachments: [], item: null, origin: github }), state: oldComment(rest) });
	assert.equal(r.code, 0, r.log);
	assert.match(r.prompts[0] ?? "", /james \(in console\): approved/);
	assert.deepEqual(r.items, []);
	assert.deepEqual(r.comments, ["**Feanor · bare**\n\nok"]);
	assert.ok(!r.posts.some((p) => p.url === "/runner/message" || (p.url === "/runner/activity" && "type" in p.body)));
	assert.deepEqual(readState([{ id: 1, body: r.states.at(-1) ?? "" }])?.state.origin, { integration: "github", ref: "7", session: null, thread: null });
});

test("a stop marks the task stopped and runs no stage", async (t) => {
	const { issue: _, ...stop } = event({ kind: "stop", via: "console", item: null });
	const r = await runStage(t, { action: "factory-event", payload: stop, state: oldComment({ ...oldState, waiting: null }) });
	assert.equal(r.code, 0, r.log);
	assert.deepEqual(r.prompts, []);
	assert.equal(readState([{ id: 1, body: r.states.at(-1) ?? "" }])?.state.stopped, true);
	assert.ok(!r.posts.some((p) => p.url === "/runner/activity"), "a stop reports no run of its own");
});
