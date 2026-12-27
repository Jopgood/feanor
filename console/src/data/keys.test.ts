import assert from "node:assert/strict";
import { test } from "node:test";
import { keys } from "./keys.ts";

test("a repository's keys are in lower case, so the address's spelling and the API's share them", () => {
	assert.deepEqual(keys.repo("Jopgood/Feanor").tasks(), ["repo", "jopgood/feanor", "tasks"]);
	assert.deepEqual(keys.repo("jopgood/feanor").tasks(), keys.repo("JOPGOOD/FEANOR").tasks());
	assert.deepEqual(keys.projects.project("Jopgood/Feanor"), ["projects", "repo", "jopgood/feanor"]);
	assert.deepEqual(keys.activity("Jopgood/Feanor"), ["activity", "jopgood/feanor"]);
	assert.deepEqual(keys.activity(null), ["activity", "all"]);
});

test("each resource has its own key, and every repository key starts with the repository's", () => {
	const r = keys.repo("a/b");
	const all = [
		keys.me(),
		keys.repos(),
		keys.tasks.all(),
		r.tasks(),
		r.task(9),
		r.pr(9),
		r.taskReviews(9),
		r.reviews(30),
		r.reviews(90),
		r.reviews(null),
		r.activity(9),
		r.activity(10),
		r.task(10),
		r.trace("t1"),
		r.trace("t2"),
		r.transcript("t1"),
		r.runs(),
		r.blueprint(),
		r.automations(),
		r.connections(),
		r.uploads(),
		keys.repo("a/c").tasks(),
		keys.projects.list(),
		keys.projects.project("a/b"),
		keys.integrations(),
		keys.activity("a/b"),
		keys.activity(null),
		keys.openFlags("a/b"),
		keys.openFlags(null),
	].map((k) => JSON.stringify(k));
	assert.equal(new Set(all).size, all.length);
	for (const k of [r.tasks(), r.task(9), r.pr(9), r.runs(), r.blueprint(), r.automations()]) assert.deepEqual(k.slice(0, 2), r.all());
});

test("a task's detail isn't under the repository's task list, so invalidating the list leaves other tasks alone", () => {
	const r = keys.repo("a/b");
	const under = (key: readonly unknown[], prefix: readonly unknown[]) => prefix.every((p, i) => key[i] === p);
	assert.equal(under(r.task(9), r.tasks()), false);
	assert.equal(under(r.pr(9), r.task(9)), true);
	assert.equal(under(keys.tasks.all(), r.tasks()), false);
});
