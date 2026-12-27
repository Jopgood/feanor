import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { dispatchedEvent } from "./run-stage.ts";
import { FACTORY_EVENT } from "./schemas/factory-event.ts";
import { parse } from "./schemas/parse.ts";
import { Workflow } from "./schemas/workflow.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (f: string): Workflow => parse(Workflow, parseYaml(readFileSync(join(root, f), "utf8")), f);

const callerTemplate = ".factory/templates/factory-caller.yml";

test("the factory workflow is reusable and sets no triggers of its own", () => {
	const wf = load(".github/workflows/factory.yml");
	assert.deepEqual(Object.keys(wf.on), ["workflow_call"]);
	assert.deepEqual(Object.keys(wf.jobs).sort(), ["run", "stop"]);
	// A called workflow can't set these for the run; the caller owns them.
	assert.equal(wf["run-name"], undefined);
	assert.equal(wf.permissions, undefined);
});

test("both jobs check out Feanor from the workflow's own repository and commit, unless it is the caller", () => {
	const wf = load(".github/workflows/factory.yml");
	for (const [name, job] of Object.entries(wf.jobs)) {
		const locate = job.steps.find((s) => s.name === "Locate Feanor");
		assert.ok(locate, `${name} locates Feanor`);
		assert.match(locate.env?.WF_REPO ?? "", /job\.workflow_repository/);
		assert.match(locate.env?.WF_REF ?? "", /github\.job_workflow_ref/);
		assert.match(locate.env?.WF_SHA ?? "", /job\.workflow_sha/);
		assert.match(locate.env?.WF_SHA ?? "", /github\.job_workflow_sha/);
		assert.match(locate.run ?? "", /= "\$GITHUB_REPOSITORY"/);
		const co = job.steps.find((s) => s.uses?.startsWith("actions/checkout") && s.with?.path === ".feanor");
		assert.ok(co, `${name} has the second checkout`);
		assert.equal(co.with?.repository, "${{ env.FEANOR_REPO }}");
		assert.equal(co.with?.ref, "${{ env.FEANOR_SHA }}");
		assert.match(String(co.with?.["sparse-checkout"]), /!\.factory\/relay/);
		assert.equal(co.if, "env.FEANOR_DIR != '.'");
		assert.ok(job.steps.indexOf(locate) < job.steps.indexOf(co));
		assert.ok(job.steps.some((s) => /\.feanor\/.*info\/exclude/.test(s.run ?? "")), `${name} excludes .feanor/`);
		assert.equal(job.env?.FEANOR_DIR, undefined);
	}
});

test("factory.yml names no repository, so a fork runs its own code", () => {
	const src = readFileSync(join(root, ".github/workflows/factory.yml"), "utf8");
	assert.doesNotMatch(src, /Jopgood\/feanor/);
});

test("the runner runs from the checked-out Feanor, not the repository", () => {
	const src = readFileSync(join(root, ".github/workflows/factory.yml"), "utf8");
	const runs = src.match(/node "\$FEANOR_DIR\/\.factory\/runner\/run-stage\.ts"/g) ?? [];
	assert.equal(runs.length, 2, "both jobs run run-stage.ts");
	assert.doesNotMatch(src, /node \.factory\/runner/);
});

test("concurrency is per job: one task per issue, a stop in its own group", () => {
	const wf = load(".github/workflows/factory.yml");
	assert.equal(wf.concurrency, undefined);
	const run = wf.jobs.run?.concurrency;
	assert.match(run?.group ?? "", /github\.event\.issue\.number/);
	assert.match(run?.group ?? "", /github\.event\.client_payload\.issue/);
	assert.equal(run?.["cancel-in-progress"], false);
	const stop = wf.jobs.stop?.concurrency;
	assert.match(stop?.group ?? "", /github\.run_id/);
	assert.notEqual(stop?.group.split("-$")[0], run?.group.split("-$")[0]);
	assert.equal(stop?.["cancel-in-progress"], false);
	// A stop runs only the stop job, and every other dispatch only the run job.
	const isStop = "(github.event.action == 'factory-event' && github.event.client_payload.kind == 'stop')";
	const of = (job: string) => (wf.jobs[job]?.if ?? "").replace(/\s+/g, " ");
	assert.ok(of("run").includes(`github.event.action != 'console-stop' && !${isStop}`), of("run"));
	assert.ok(of("stop").includes(`(github.event.action == 'console-stop' || ${isStop})`), of("stop"));
});

test("the factory workflow takes pnpm's version from one package.json, never a pinned one", () => {
	const wf = load(".github/workflows/factory.yml");
	const setups = Object.values(wf.jobs).flatMap((j) => j.steps.filter((s) => s.uses?.startsWith("pnpm/action-setup")));
	assert.ok(setups.length > 0);
	// A pinned version conflicts with a repository whose package.json names its own pnpm.
	for (const s of setups) assert.deepEqual(s.with, { package_json_file: "${{ env.FEANOR_DIR }}/.factory/runner/package.json" });
});

test("the factory workflow installs the runner outside any pnpm workspace", () => {
	const wf = readFileSync(join(root, ".github/workflows/factory.yml"), "utf8");
	// In a repository with pnpm-workspace.yaml, pnpm 11 installs nothing for a
	// folder that isn't one of the workspace's packages, so yaml goes missing.
	const installs = wf.match(/pnpm install --dir "\$FEANOR_DIR[^\n]*/g) ?? [];
	assert.ok(installs.length > 0);
	for (const line of installs) assert.match(line, /--ignore-workspace/);
	// Callers get the runner's dependencies only, not TypeScript.
	for (const line of installs) assert.match(line, /--prod/);
});

test("the factory workflow doesn't use a personal token", () => {
	const wf = readFileSync(join(root, ".github/workflows/factory.yml"), "utf8");
	assert.doesNotMatch(wf, /FACTORY_GH_TOKEN/);
});

test("the caller template and Feanor's own caller share triggers and permissions", () => {
	const tpl = load(callerTemplate);
	const self = load(".github/workflows/factory-self.yml");
	for (const c of [tpl, self]) {
		assert.deepEqual(Object.keys(c.on).sort(), ["issue_comment", "issues", "repository_dispatch", "workflow_dispatch"]);
		assert.equal(c.on.repository_dispatch?.types, undefined, "no types list");
		// The relay reads `factory #<issue> <event>` back from each run (parseRunName in the relay's api.ts).
		assert.match(c["run-name"] ?? "", /^factory #\$\{\{ .+ \}\} \$\{\{ .+ \}\}$/);
		assert.deepEqual(c.permissions, {
			actions: "write", contents: "write", "id-token": "write", issues: "write", "pull-requests": "write",
		});
		const jobs = Object.values(c.jobs);
		assert.equal(jobs.length, 1);
		assert.equal(jobs[0]?.secrets, "inherit");
	}
	assert.equal(Object.values(tpl.jobs)[0]?.uses, "Jopgood/feanor/.github/workflows/factory.yml@v1");
	assert.equal(Object.values(self.jobs)[0]?.uses, "./.github/workflows/factory.yml");
	assert.equal(tpl["run-name"], self["run-name"]);
});

// The caller has no types list, so any dispatch starts a run; the runner filters on the action.
test("the runner reads the dispatch type the relay sends, and the ones it replaced", () => {
	const relay = readFileSync(join(root, ".factory/relay/src/dispatch.ts"), "utf8");
	assert.match(relay, /event_type: FACTORY_EVENT/);
	const nobody = { issue: 1, author: "a", actor: "a", text: "t", attachments: [], item: null, kind: "replied", origin: { integration: "x", displayName: "X", can: {}, issue: 1, ref: null, session: null, thread: null }, linear: { id: "i", identifier: "J-1", url: "u", title: "t", description: "" } };
	for (const type of [FACTORY_EVENT, "linear-agent", "console-reply", "console-approve", "console-retry", "console-stop"]) assert.ok(dispatchedEvent(type, nobody), type);
	assert.equal(dispatchedEvent("error-monitor", nobody), null);
});

test("a cut-off stage's trace is redacted and kept before the artifact is uploaded", () => {
	const steps = load(".github/workflows/factory.yml").jobs.run?.steps ?? [];
	const at = (name: string) => steps.findIndex((s) => s.name === name);
	const step = steps[at("Upload unfinished traces")];
	assert.ok(at("Run factory") < at("Upload unfinished traces") && at("Upload unfinished traces") < at("Upload run artifacts"));
	assert.equal(step?.if, "always()");
	assert.equal(step?.["continue-on-error"], true);
	assert.equal(step?.run, 'node "$FEANOR_DIR/.factory/runner/trace-upload.ts"');
	const run = steps[at("Run factory")];
	assert.equal(step?.env?.FACTORY_ARTIFACTS, run?.env?.FACTORY_ARTIFACTS);
	// The signal of a Stop has to reach the runner, not only its shell.
	assert.match(run?.run ?? "", /^exec node /);
	// The trace folder itself, unredacted, is never uploaded.
	assert.equal(steps[at("Upload run artifacts")]?.with?.path, "${{ runner.temp }}/factory-artifacts");
});

test("the run job's last step reports how the run ended, whatever happened before it", () => {
	const wf = load(".github/workflows/factory.yml");
	const steps = wf.jobs.run?.steps ?? [];
	const last = steps.at(-1);
	assert.equal(last?.name, "Report run end");
	// always(): it runs after a failure, a cancel (Stop) and a timeout too.
	assert.match(last?.if ?? "", /^always\(\)/);
	assert.match(last?.if ?? "", /env\.FEANOR_TASK_ISSUE != ''/);
	assert.equal(last?.env?.JOB_STATUS, "${{ job.status }}");
	assert.equal(last?.run, 'node "$FEANOR_DIR/.factory/runner/run-log.ts" run-finished');
	// A relay that can't be reached never fails the job.
	assert.equal(last?.["continue-on-error"], true);
	// The stop job reports no run of its own.
	assert.ok(!(wf.jobs.stop?.steps ?? []).some((s) => s.name === "Report run end"));
});

test("the review eval only starts by hand, can only read, and leaves no credentials for a review to find", () => {
	const wf = load(".github/workflows/review-eval.yml");
	assert.deepEqual(Object.keys(wf.on), ["workflow_dispatch"]);
	assert.deepEqual(wf.permissions, { contents: "read" });
	const steps = wf.jobs.eval?.steps ?? [];
	assert.equal(steps.find((s) => s.uses?.startsWith("actions/checkout"))?.with?.["persist-credentials"], false);
	// An input in a script would be run as shell.
	for (const s of steps) assert.doesNotMatch(s.run ?? "", /\$\{\{/);
});
