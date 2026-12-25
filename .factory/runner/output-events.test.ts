import assert from "node:assert/strict";
import { test } from "node:test";
import { outputEvents } from "./output-events.ts";
import type { SendEvent } from "./types/task.ts";

const PR = "https://github.com/o/r/pull/7";

/** The events of a run on pull requests whose state is `pulls`, by number. */
function setup(pulls: Record<number, { state: string; draft: boolean }>, before: Record<string, Record<string, unknown>> = {}) {
	const sent: Parameters<SendEvent>[0][] = [];
	const asked: string[] = [];
	const gh = (args: string[]) => {
		asked.push(args.join(" "));
		const pull = pulls[Number(args[1]?.split("/").at(-1))];
		if (!pull) throw new Error("gh api failed: 404");
		return JSON.stringify(pull);
	};
	const events = outputEvents({ repo: "o/r", gh, send: async (e) => void sent.push(e) }, before);
	return { sent, asked, events, pulls };
}

test("a pull request is told once, when it is no longer a draft", async () => {
	const pulls = { 7: { state: "open", draft: true } };
	const { sent, events } = setup(pulls);
	const outputs = { implement: { pr: PR, ready: true } };
	await events.settled({ outputs });
	assert.deepEqual(sent, [], "a draft isn't ready");
	pulls[7].draft = false; // the review marked it ready
	await events.settled({ outputs });
	await events.settled({ outputs, done: true });
	assert.deepEqual(sent, [{ kind: "pull_request_ready", pr: PR }, { kind: "task_done" }]);
});

test("one that was ready before the run, is closed, is in another repository or can't be read isn't told", async () => {
	const implement = { pr: PR };
	const { sent, events, asked } = setup({ 7: { state: "open", draft: false }, 8: { state: "closed", draft: false } }, { implement });
	await events.settled({ outputs: { implement, other: { pr: ["#8", "#9", "https://github.com/x/y/pull/1"] } } });
	assert.deepEqual(sent, []);
	assert.ok(!asked.some((a) => a.includes("x/y")));
});

test("a failed or stopped task, a question and a finished task are one event each; a stage on the way is none", async () => {
	const { sent, events } = setup({});
	await events.settled({ failed: null, waiting: null, done: false });
	await events.settled({ failed: { stage: "implement", error: "" }, waiting: "implement" });
	await events.settled({ stopped: true });
	await events.settled({ failed: null, waiting: "triage" });
	await events.settled({ done: true });
	assert.deepEqual(sent.map((e) => e.kind), ["task_failed", "task_failed", "question", "task_done"]);
});

test("an event the relay refuses is only a warning", async () => {
	const events = outputEvents({ repo: "o/r", gh: () => "{}", send: () => Promise.reject(new Error("relay /runner/event: 404 not found")) }, {});
	await events.settled({ done: true });
});
