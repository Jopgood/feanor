import assert from "node:assert/strict";
import { test } from "node:test";
import { abilities, comeBack, direction, eventNames, scopeName, splitScope } from "./connections.ts";

const account = { account: "org", name: "Jopgood", error: null, scopes: [{ id: "t1", name: "Engineering", children: [{ id: "t1/p1", name: "Editor" }] }, { id: "t2", name: "API", children: [] }] };

test("a scope reads by its names, and by its ID once the account no longer has it", () => {
	assert.equal(scopeName(account, "t1"), "Engineering");
	assert.equal(scopeName(account, "t1/p1"), "Engineering / Editor");
	assert.equal(scopeName(account, "gone"), "gone");
	assert.equal(scopeName(undefined, "t1"), "t1");
});

test("splitScope gives the form's two choices back", () => {
	assert.deepEqual(splitScope(account, "t1/p1"), { scope: "t1", child: "t1/p1" });
	assert.deepEqual(splitScope(account, "t2"), { scope: "t2", child: "" });
	assert.deepEqual(splitScope(account, "gone"), { scope: "", child: "" });
});

test("direction and abilities say what a connection does", () => {
	assert.equal(direction({ input: true, outputEvents: [] }), "Input");
	assert.equal(direction({ input: false, outputEvents: ["done"] }), "Output");
	assert.equal(direction({ input: true, outputEvents: ["done"] }), "Input and output");
	assert.deepEqual(abilities({ start: true, converse: true, output: false, steps: false, attachments: false }), ["Starts tasks", "Questions and answers"]);
	assert.deepEqual(abilities({ start: false, converse: false, output: true, steps: false, attachments: false }), ["Posts events"]);
	assert.equal(eventNames(["question", "task_done", "new_kind"]), "Question asked, Task done, new_kind");
});

test("a sign-in page is told where to come back to", () => {
	assert.equal(comeBack("/console/auth/linear", "/r/a/b/integrations"), "/console/auth/linear?next=%2Fr%2Fa%2Fb%2Fintegrations");
});
