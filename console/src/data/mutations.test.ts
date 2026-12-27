// Behavior 12: each mutation invalidates the queries it changes, checked with a QueryClient spy.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MutationObserver, type MutationOptions, QueryClient, type QueryKey } from "@tanstack/react-query";
import { keys } from "./keys.ts";
import { connectMutation, disconnectMutation } from "./integrations.ts";
import { createTaskMutation, uploadMutation } from "./new-task.ts";
import { mergeSetupPrMutation, openSetupPrMutation, putSecretMutation } from "./projects.ts";
import { sendReviewMutation } from "./pull-requests.ts";
import { setOutcomeMutation } from "./reviews.ts";
import { startStepMutation } from "./steps.ts";
import { taskActionMutation } from "./tasks.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

/** Answers every request with `body`, and records the method and path. */
function answer(body: unknown, status = 200) {
	const calls: string[] = [];
	globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		calls.push(`${init?.method ?? "GET"} ${String(input)}`);
		return new Response(JSON.stringify(body), { status });
	};
	return calls;
}

/** A client whose `invalidateQueries` records the keys it was given. */
function spyClient() {
	const client = new QueryClient();
	const invalidated: QueryKey[] = [];
	client.invalidateQueries = async (filters) => {
		if (filters?.queryKey) invalidated.push(filters.queryKey);
	};
	return { client, invalidated };
}

async function run<TData, TVars>(client: QueryClient, options: MutationOptions<TData, Error, TVars>, vars: TVars): Promise<TData> {
	return new MutationObserver(client, options).mutate(vars);
}

const sorted = (ks: readonly QueryKey[]) => ks.map((k) => JSON.stringify(k)).sort();

const taskKeys = (repo: string, issue: number) => [keys.repo(repo).task(issue), keys.repo(repo).pr(issue), keys.repo(repo).tasks(), keys.tasks.all()];
const projectKeys = (repo: string) => [keys.projects.project(repo), keys.projects.list(), keys.repos()];

for (const action of ["reply", "approve", "retry", "stop"] as const) {
	test(`a task's ${action} invalidates the task, its pull request, the repository's tasks and all tasks`, async () => {
		const calls = answer({ ok: true });
		const { client, invalidated } = spyClient();
		await run(client, taskActionMutation(client, "Jopgood/feanor", 9), { action, text: "hi" });
		assert.deepEqual(calls, [`POST /api/repos/Jopgood/feanor/tasks/9/${action}`]);
		assert.deepEqual(sorted(invalidated), sorted(taskKeys("Jopgood/feanor", 9)));
	});
}

test("starting a delivery step invalidates its parent task and the task lists", async () => {
	const calls = answer({ ok: true, issue: 21 });
	const { client, invalidated } = spyClient();
	await run(client, startStepMutation(client, "Jopgood/feanor", 9), 2);
	assert.deepEqual(calls, ["POST /api/repos/Jopgood/feanor/tasks/9/steps/2/start"]);
	assert.deepEqual(sorted(invalidated), sorted(taskKeys("Jopgood/feanor", 9)));
});

test("sending a review invalidates the same keys as a task action", async () => {
	const calls = answer({ ok: true, review: 4 });
	const { client, invalidated } = spyClient();
	await run(client, sendReviewMutation(client, "Jopgood/feanor", 9), undefined);
	assert.deepEqual(calls, ["POST /api/repos/Jopgood/feanor/tasks/9/review"]);
	assert.deepEqual(sorted(invalidated), sorted(taskKeys("Jopgood/feanor", 9)));
});

test("setting an outcome invalidates the task's findings and the measures of every period", async () => {
	const calls = answer({ ok: true });
	const { client, invalidated } = spyClient();
	await run(client, setOutcomeMutation(client, "Jopgood/feanor", 9), { finding: { review_id: "r1", seq: 2 }, outcome: "wrong", note: "" });
	assert.deepEqual(calls, ["POST /api/repos/Jopgood/feanor/findings/r1/2/outcome"]);
	const r = keys.repo("Jopgood/feanor");
	assert.deepEqual(sorted(invalidated), sorted([r.taskReviews(9), r.allReviews()]));
	for (const days of [30, null]) assert.deepEqual(r.reviews(days).slice(0, 3), r.allReviews(), "a prefix of each period's key");
});

test("a failed task action invalidates nothing", async () => {
	answer({ error: "nope" }, 500);
	const { client, invalidated } = spyClient();
	await assert.rejects(run(client, taskActionMutation(client, "a/b", 1), { action: "retry" }));
	assert.deepEqual(invalidated, []);
});

const repo = "Jopgood/marky";
const projectMutations: [string, unknown, (c: QueryClient) => Promise<unknown>, string][] = [
	["opening the setup pull request", { pr: { url: "u", number: 3 } }, (c) => run(c, openSetupPrMutation(c, repo), undefined), `POST /api/projects/${repo}/setup-pr`],
	["merging the setup pull request", { merged: true, sha: null }, (c) => run(c, mergeSetupPrMutation(c, repo), 3), `POST /api/projects/${repo}/setup-pr/merge`],
	[
		"putting the secret",
		{ ok: true, name: "CLAUDE_CODE_OAUTH_TOKEN" },
		(c) => run(c, putSecretMutation(c, repo), { name: "CLAUDE_CODE_OAUTH_TOKEN", encrypted_value: "x", key_id: "k" }),
		`PUT /api/projects/${repo}/secret`,
	],
];

for (const [name, body, mutate, call] of projectMutations) {
	test(`${name} invalidates the repository's project state, the project list and /api/repos`, async () => {
		const calls = answer(body);
		const { client, invalidated } = spyClient();
		await mutate(client);
		assert.deepEqual(calls, [call]);
		assert.deepEqual(sorted(invalidated), sorted(projectKeys(repo)));
	});
}

const connection = { integration: "linear", account: "org", scope: "t1/p1" };

test("connecting and disconnecting invalidate the repository's connections and its project state", async () => {
	const changed = sorted([keys.repo(repo).connections(), ...projectKeys(repo)]);
	let calls = answer({ connections: [], others: {}, moved: null });
	let spy = spyClient();
	assert.deepEqual(await run(spy.client, connectMutation(spy.client, repo), connection), { linkedTo: null, moved: null });
	assert.deepEqual(calls, [`PUT /api/repos/${repo}/connections`]);
	assert.deepEqual(sorted(spy.invalidated), changed);

	calls = answer({ deleted: 1, others: {} });
	spy = spyClient();
	await run(spy.client, disconnectMutation(spy.client, repo), connection);
	await run(spy.client, disconnectMutation(spy.client, repo), null);
	assert.deepEqual(calls, [`DELETE /api/repos/${repo}/connections?integration=linear&account=org&scope=t1%2Fp1`, `DELETE /api/repos/${repo}/connections`]);
	assert.deepEqual(sorted(spy.invalidated), sorted([...spy.invalidated.slice(0, 4), ...spy.invalidated.slice(0, 4)]));
	assert.deepEqual(sorted(spy.invalidated.slice(0, 4)), changed);
});

test("a scope that would move comes back as linkedTo and changes nothing; once moved, the other repository reads again too", async () => {
	answer({ error: "Connected elsewhere.", linkedTo: "a/other" }, 409);
	let spy = spyClient();
	assert.deepEqual(await run(spy.client, connectMutation(spy.client, repo), connection), { linkedTo: "a/other", moved: null });
	assert.deepEqual(spy.invalidated, []);
	answer({ connections: [], others: {}, moved: "a/other" });
	spy = spyClient();
	await run(spy.client, connectMutation(spy.client, repo), { ...connection, confirm: true });
	assert.deepEqual(sorted(spy.invalidated), sorted([keys.repo(repo).connections(), keys.repo("a/other").connections(), ...projectKeys(repo)]));
	answer({ error: "Connect Linear first." }, 409);
	await assert.rejects(run(spy.client, connectMutation(spy.client, repo), connection), { message: "Connect Linear first." });
});

test("New task creates the task and invalidates the repository's tasks and all tasks", async () => {
	const calls = answer({ ok: true, issue: 20, started: true });
	const { client, invalidated } = spyClient();
	const made = await run(client, createTaskMutation(client, repo), { title: "Fix it", description: "" });
	assert.equal(made.issue, 20);
	assert.deepEqual(calls, [`POST /api/repos/${repo}/tasks`]);
	assert.deepEqual(sorted(invalidated), sorted([keys.repo(repo).tasks(), keys.tasks.all()]));
});

test("an image is sent as its own bytes", async () => {
	const file = new Blob(["png"], { type: "image/png" });
	let sent: RequestInit | undefined;
	globalThis.fetch = async (_input, init) => {
		sent = init;
		return new Response(JSON.stringify({ id: "1", url: "https://c/1" }));
	};
	const { client } = spyClient();
	assert.equal((await run(client, uploadMutation(repo), file)).url, "https://c/1");
	assert.equal(sent?.body, file);
	assert.equal(new Headers(sent?.headers).get("content-type"), "image/png");
});
