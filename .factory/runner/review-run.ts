// Runs a review stage (specs/review-stage.md): picks what to review, sets up the working folder for
// `claude`'s finders and verifiers, reads what they wrote, stores the review in the relay, and posts
// one GitHub review when the rounds end. The decisions are in review.ts, and the prompts in
// review-prompt.ts. run-stage.ts runs `claude` in between, with the gates every stage has.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type * as z from "zod";
import { tokenFile } from "./app-token.ts";
import { routes } from "./blueprint.ts";
import { sendOutcomes } from "./feedback.ts";
import { fetchCommit, type Git, gitIn, pullCommit, pullRange, works } from "./git.ts";
import { fixOutcomes, reviewOutcomes } from "./outcomes.ts";
import { findKnownValue, knownSecrets, redactor } from "./redact.ts";
import { causeText, oidcToken, refused, relayUrl, retryingFetch, sendRelay } from "./report.ts";
import { pullRefs } from "./rules.ts";
import {
	bugList,
	bugsForState,
	chooseRoute,
	commentable,
	completeVoters,
	countVotes,
	endMessage,
	filesToReview,
	fixAnswers,
	fixedIn,
	fixRuns,
	needsFullDiff,
	notesOf,
	openBugsOf,
	plural,
	reviewBody,
	reviewMarker,
	reviewOutputs,
	roundsUsed,
	splitBugs,
	takeFindings,
	uniqueNotes,
	withReasons,
} from "./review.ts";
import { reviewAgents, reviewPrompt } from "./review-prompt.ts";
import { PostedReview, PostedReviewPages, ReviewedPull } from "./schemas/github.ts";
import { ReviewConfig, type Blueprint, type Stage } from "./schemas/blueprint.ts";
import { parse } from "./schemas/parse.ts";
import { type Finding, type ReviewOutcome, type ReviewSettings, ReviewsResponse, type StoredReview } from "./schemas/review.ts";
import { FinderReport, MergedFindings, type OpenBug, type ReviewOutputs, VerifierVotes } from "./schemas/review-files.ts";
import { resolveSettings } from "./settings.ts";
import { runEntries } from "./state.ts";
import { heldTokens, heldTokensFile } from "./trace-capture.ts";
import type { Definition } from "./types/definition.ts";
import type { PullRef } from "./types/gates.ts";
import type { Env, RelayOptions } from "./types/io.ts";
import type { FixAnswers, Note, PreparedReview, ReviewBrief, ReviewContext, ReviewDefinition, ReviewDiff, Reviewer, ReviewFolder, ReviewInput, ReviewJob, ReviewReport, ReviewStep, VoteSet } from "./types/review.ts";

const runnerDir = dirname(fileURLToPath(import.meta.url));
/** What the hook runs from, besides `node_modules`. */
const HOOK_FILES = ["hooks/block-merge.ts", "hooks/settings.json", "schemas/hook.ts", "schemas/parse.ts", "package.json"];
/** How long `claude` waits for its background subagents after its last turn; its own default is 10 minutes. */
const WAIT_MS = 30 * 60 * 1000;
const RULE_FILES = ["AGENTS.md", "REVIEW.md"];
/** A review that failed is tried this many times in all, unless its own budget stopped it. */
const MAX_ATTEMPTS = 2;

const warn = (text: string): void => console.log(`::warning::${text.replace(/\s*\n\s*/g, " ")}`);
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The run stopped at its limit: the stage's own budget, or what was left of the task's. */
export class BudgetStop extends Error {}

/**
 * The results of a finished run, from `read`. Throws the cause when there are none: how the run ended
 * comes before what its files lack.
 */
export function readRun<T>(run: Parameters<ReviewJob["finish"]>[0], read: () => T): T {
	const usd = (n: number) => `$${n.toFixed(2)}`;
	const stopped = (why = "") => new BudgetStop(`it reached its budget${run.limit == null ? "" : ` of ${usd(run.limit)}`}, with ${usd(run.cost)} spent${why && ` (${why})`}`);
	if (run.subtype === "error_max_budget_usd") throw stopped();
	try {
		if (run.failed) throw new Error(run.error ?? "`claude` did not finish cleanly");
		return read();
	} catch (e) {
		// At its budget, `claude` stops its background subagents but can still end without an error.
		if (run.limit != null && run.cost >= run.limit) throw stopped(errorText(e));
		throw e;
	}
}

// ---------- the definition ----------

/**
 * Every review stage of the blueprint, read in full. The runner loads them when the job starts, so a
 * pull request can't change its own review through the checkout. Throws, naming the setting, when one
 * can't work.
 */
export function loadReviews(def: Pick<Definition, "factory" | "worker" | "prompt">, blueprint: Blueprint, readLens: (name: string) => string | null): Record<string, ReviewDefinition> {
	const out: Record<string, ReviewDefinition> = {};
	for (const [name, stage] of Object.entries(blueprint.stages ?? {})) {
		if (!stage.review) continue;
		const at = `blueprint.stages.${name}`;
		const config = parse(ReviewConfig, stage.review, `${at}.review`);
		if (config.quorum > config.verifiers) throw new Error(`${at}.review.quorum is ${config.quorum}, above its ${config.verifiers} verifiers, so no finding could be confirmed.`);
		const to = routes(stage);
		if (to.some((r) => r.gate)) throw new Error(`${at}.to has a gate, but the runner chooses a review's route itself. Put the gate on the stage after it.`);
		if (config.fix !== false && !to.some((r) => r.stage === config.fix)) throw new Error(`${at}.review.fix is "${config.fix}", which isn't in ${at}.to.`);
		const [end, ...more] = to.filter((r) => r.stage !== config.fix);
		if (!end || more.length) throw new Error(`${at}.to must hold exactly one route${config.fix === false ? " when review.fix is false" : ` besides review.fix ("${config.fix}")`}: where the task goes when the rounds end.`);
		const lenses = config.lenses.map((lens) => {
			const text = readLens(lens);
			if (text === null) throw new Error(`${at}.review.lenses names "${lens}", but there is no lenses/${lens}.md in the repository's .factory/ or Feanor's.`);
			return { name: lens, text };
		});
		const settings = resolveSettings(def, name);
		const hooks = new Map(HOOK_FILES.map((f) => [f, readFileSync(join(runnerDir, f), "utf8")]));
		out[name] = { config, next: end.stage, settings, worker: def.worker(settings.worker).body, prompt: def.prompt(stage), lenses, hooks };
	}
	return out;
}

/** What a review runs with, as it is recorded. Its budget is the stage's own, not the task's. */
export const settingsOf = ({ config, settings }: Pick<ReviewDefinition, "config" | "settings">, stage: Pick<Stage, "budget_usd"> | undefined): ReviewSettings => ({
	model: settings.model,
	effort: settings.effort,
	lenses: config.lenses.map((l) => l.slice(0, 100)),
	verifiers: config.verifiers,
	quorum: config.quorum,
	budget_usd: stage?.budget_usd ?? null,
});

// ---------- git ----------

/** Without the settings and tools of whoever configured this git, which can change a diff's form. */
const DIFF = ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];

/** The files a range changes; a renamed one counts under both names. */
const changed = (git: Git, from: string, to: string): string[] => git(...DIFF, "--name-only", "--no-renames", "-z", from, to).split("\0").filter(Boolean);

/** The diff of a review of `head`: the whole pull request's, or only what changed since `last` in the files it still changes. */
export function reviewDiff(checkout: string, { mergeBase, head, last }: { mergeBase: string; head: string; last: string | null }): ReviewDiff {
	const git = gitIn(checkout);
	const pull = changed(git, mergeBase, head);
	const full = needsFullDiff(last, (sha) => works(() => git("merge-base", "--is-ancestor", sha, head)));
	if (full || last === null) return { base: mergeBase, full: true, files: pull, text: git(...DIFF, mergeBase, head) };
	const files = filesToReview(changed(git, last, head), pull);
	return { base: last, full: false, files, text: files.length ? git(...DIFF, last, head, "--", ...files) : "" };
}

// ---------- limits on the run ----------

/**
 * A review run's environment, from `claude`'s: no GitHub token, no way to ask for an OIDC token, no git
 * credentials, no instructions loaded from the checked-out pull request, and the hook set to refuse
 * every push and every `gh` command.
 */
export function reviewEnv(env: Env, { hooks, gitConfig }: { hooks: string; gitConfig: string }): Env {
	const dropped = /^(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|ACTIONS_ID_TOKEN_.*|GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)|GIT_ASKPASS|SSH_AUTH_SOCK)$/;
	return {
		...Object.fromEntries(Object.entries(env).filter(([k]) => !dropped.test(k))),
		GIT_CONFIG_GLOBAL: gitConfig,
		GIT_TERMINAL_PROMPT: "0",
		FEANOR_REVIEW: "1",
		FEANOR_HOOKS_DIR: hooks,
		CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: String(WAIT_MS),
		CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
	};
}

/**
 * Takes the files that hold GitHub tokens away while a review runs, and gives a function that puts them
 * back. They also come back when the runner exits, for the workflow's last steps.
 */
export function hideTokens(env: Env = process.env): () => void {
	const saved = [tokenFile(env), heldTokensFile(env)].flatMap((file) => (file && existsSync(file) ? [{ file, text: readFileSync(file, "utf8") }] : []));
	const restore = () => {
		process.off("exit", restore);
		for (const { file, text } of saved.splice(0)) writeFileSync(file, text, { mode: 0o600 });
	};
	process.once("exit", restore);
	for (const { file } of saved) rmSync(file, { force: true });
	return restore;
}

// ---------- the working folder ----------

export function makeFolder(env: Env): ReviewFolder {
	const root = mkdtempSync(join(env.RUNNER_TEMP ?? tmpdir(), "feanor-review-"));
	const at = (name: string) => join(root, name);
	const folder = { root, work: at("work"), head: at("head"), input: at("input"), finders: at("finders"), findings: at("findings.json"), votes: at("votes") };
	for (const dir of [folder.work, join(folder.input, "rules"), folder.finders, folder.votes]) mkdirSync(dir, { recursive: true });
	return folder;
}

/** Writes the hook as it was when the job started, and gives its folder. */
export function writeHooks(root: string, files: ReviewDefinition["hooks"]): string {
	const dir = join(root, "runner");
	for (const [path, text] of files) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
	symlinkSync(join(runnerDir, "node_modules"), join(dir, "node_modules"));
	return join(dir, "hooks");
}

/** The rule files a commit has, by name. */
export const rulesAt = (git: Git, commit: string): Map<string, string> =>
	new Map(RULE_FILES.filter((f) => works(() => git("cat-file", "-e", `${commit}:${f}`))).map((f) => [f, git("show", `${commit}:${f}`)]));

/**
 * The working folder, prompt and agents of one review: everything `claude` gets, and nothing about where
 * the texts came from. The stage and the eval (eval-run.ts) both use it, so an eval tests the real review.
 * `git` is the repository the head commit is checked out from.
 */
export function prepareReview({ name, def, repo, git, pull, head, diff, request, issue, rules, open = [], answers = new Map() }: ReviewInput): PreparedReview {
	const folder = makeFolder(process.env);
	let closed = false;
	const close = () => {
		if (closed) return;
		closed = true;
		if (!works(() => git("worktree", "remove", "--force", folder.head))) works(() => git("worktree", "prune"));
		rmSync(folder.root, { recursive: true, force: true });
	};
	try {
		git("worktree", "add", "--quiet", "--detach", folder.head, head);
		const write = (path: string, data: unknown) => writeFileSync(join(folder.input, path), typeof data === "string" ? data : `${JSON.stringify(data, null, 2)}\n`);
		write("diff.patch", diff.text);
		write("files.txt", diff.files.map((f) => `${f}\n`).join(""));
		write("pull.md", `# ${pull.title}\n\n${pull.html_url}\n\n${pull.body ?? ""}\n`);
		write("request.json", request);
		if (issue !== undefined) write("issue.json", issue);
		for (const [file, text] of rules) write(`rules/${file}`, text);
		if (open.length) {
			write("open-bugs.json", open);
			write("fixes.json", [...answers.values()]);
		}
		const gitConfig = join(folder.root, "gitconfig");
		writeFileSync(gitConfig, "");
		const hooks = writeHooks(folder.root, def.hooks);
		const brief: ReviewBrief = { folder, repo, pr: pull.html_url, base: diff.base, head, full: diff.full, openBugs: open.length, rules: [...rules.keys()] };
		const agents = join(folder.root, "agents.json");
		writeFileSync(agents, JSON.stringify(reviewAgents(brief, def), null, 2));
		return {
			folder,
			prompt: reviewPrompt(name, brief, def),
			options: { cwd: folder.work, env: (env) => reviewEnv(env, { hooks, gitConfig }), agents, hookSettings: join(hooks, "settings.json"), hideTokens },
			close,
		};
	} catch (e) {
		close();
		throw e;
	}
}

// ---------- the results ----------

type Redact = (value: unknown) => unknown;

/** Reads one file the run wrote, redacted before anything looks at it. Null when it isn't there. */
function readResult<S extends z.ZodType>(folder: ReviewFolder, path: string, schema: S, redact: Redact): z.infer<S> | null {
	const file = join(folder.root, path);
	if (!existsSync(file)) return null;
	let data: unknown;
	try {
		data = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		// JSON.parse's own message quotes the file.
		throw new Error(`${path} isn't valid JSON`);
	}
	return parse(schema, redact(data), path);
}

/** A finding's path from the repository's root, whichever way an agent wrote it. */
const repoPath = (file: string, head: string): string => (file.startsWith(`${head}/`) ? file.slice(head.length + 1) : file).replace(/^(?:\.\/)+/, "");

/** The review's findings with their votes counted. Throws, with the reason, when the run isn't complete. */
export function readFindings(folder: ReviewFolder, config: ReviewDefinition["config"], open: readonly OpenBug[], redact: Redact): { findings: Finding[]; dropped: number } {
	let reported = 0;
	for (const lens of config.lenses) {
		const report = readResult(folder, `finders/${lens}.json`, FinderReport, redact);
		if (!report) throw new Error(`the ${lens} lens has no report`);
		reported += report.findings.length;
	}
	const merged = readResult(folder, "findings.json", MergedFindings, redact);
	if (!merged && (reported || open.length)) throw new Error("findings.json is missing");
	const all = merged ?? { findings: [], dropped: 0 };
	if (reported && !all.findings.length) throw new Error("findings.json leaves out every reported finding");
	const missing = open.filter((b) => !all.findings.some((f) => f.id === b.id));
	if (missing.length) throw new Error(`findings.json leaves out ${plural(missing.length, "open bug")}`);
	const taken = takeFindings({ ...all, findings: all.findings.map((f) => ({ ...f, file: repoPath(f.file, folder.head) })) }, open);
	if (!taken.findings.length) return { findings: [], dropped: taken.dropped };
	const sets: VoteSet[] = [];
	for (let n = 1; n <= config.verifiers; n++) {
		const file = readResult(folder, `votes/${n}.json`, VerifierVotes, redact);
		if (file) sets.push({ verifier: n, votes: new Map(file.votes.map((v) => [v.id, v])) });
	}
	const complete = completeVoters(taken.findings.map((f) => f.id), sets);
	if (complete < config.quorum) throw new Error(`only ${complete} of ${config.verifiers} verifiers voted on every finding, and ${config.quorum} are needed`);
	return { findings: countVotes(taken.findings, sets, config.quorum, open), dropped: taken.dropped };
}

// ---------- the relay ----------

/** Reads a pull request's last reviewed commit and the issue's reviews. Throws on failure. */
export async function readReviews(pr: number, issue: number, { env = process.env, fetchFn = fetch, retryDelayMs }: RelayOptions = {}): Promise<ReviewsResponse> {
	const url = relayUrl(env);
	const send = retryingFetch(fetchFn, retryDelayMs);
	const token = await oidcToken(url, env, send);
	const r = await send(`${url}/runner/reviews?pr=${pr}&issue=${issue}`, { headers: { Authorization: `Bearer ${token}` } });
	if (!r.ok) throw await refused("reviews", r);
	return parse(ReviewsResponse, await r.json(), "relay /runner/reviews response");
}

// ---------- the stage ----------

/** The last stage of the task that hands over to the review: its outputs name the pull request. */
function sourceStage({ name, def, blueprint, state }: Pick<ReviewContext, "name" | "def" | "blueprint" | "state">): string | null {
	const before = runEntries(state).findLast((r) => r.stage !== null && r.stage !== name && routes(blueprint.stages[r.stage] ?? {}).some((to) => to.stage === name));
	return before?.stage ?? (def.config.fix || null);
}

/** One review: what it covers, and what the task had before it. */
interface Plan {
	pull: ReviewedPull;
	others: string[];
	head: string;
	mergeBase: string;
	/** Bugs an earlier round left open, with the fixing stage's reasons. */
	open: OpenBug[];
	used: number;
	/** Reviews of this task that finished. */
	rounds: number;
	/** The last reviewed commit, or null. */
	reviewed: string | null;
	/** What the fixing stage says it did about `open`. Empty when a newer review has already judged it. */
	answers: FixAnswers;
}

/** A review stage of one job. It remembers what D1 may not have: nits found so far, and a failed try. */
export function createReviewer(ctx: ReviewContext): Reviewer {
	const { issue, name, def, state, repo, gh, checkout } = ctx;
	const { config } = def;
	const git = gitIn(checkout);
	// Read each time: the runner's GitHub token is renewed during long jobs.
	const secrets = () => knownSecrets(process.env, heldTokens());
	const redact: Redact = (value) => redactor(secrets())(value);
	const notes: Note[] = [];
	let failures = 0;
	let dropped = 0;

	const previous = (): ReviewOutputs | null => reviewOutputs(state.outputs?.[name]);
	const step = (next: string, message: string, outputs: ReviewOutputs | null, failed = false): ReviewStep => ({ next, message, outputs, failed });
	const taskId = (): string => `${issue}/${runEntries(state)[0]?.url ?? "local"}`;

	/** No review: the task goes on, and a draft stays a draft. */
	const skip = (reason: string, pr: string | null, others: readonly string[] = []): ReviewStep => {
		const before = previous();
		const open = before?.open_bugs ?? [];
		const message = [
			`Not reviewed: ${reason}.`,
			...(open.length ? [`Open bugs from earlier rounds:\n\n${bugList(open)}`] : []),
			...(others.length ? [`Also not reviewed: ${others.join(", ")}.`] : []),
		].join("\n\n");
		return step(def.next, message, { ...(before ?? { head: null, rounds: 0, fixed: 0, nits: 0, pre_existing: 0, url: null, open_bugs: [] }), pr, status: "skipped", reason });
	};

	const readPull = (ref: PullRef): ReviewedPull => parse(ReviewedPull, JSON.parse(gh(["api", `repos/${repo}/pulls/${ref.number}`]) || "{}"), `GitHub pull request ${repo}#${ref.number}`);

	/** The pull request to review, or why there is none. */
	const findPull = (): { pull: ReviewedPull; others: string[] } | ReviewStep => {
		const source = sourceStage(ctx);
		const outputs = (source && state.outputs?.[source]) || {};
		const refs = pullRefs(outputs.pr, repo);
		const first = refs[0]?.url ?? null;
		if (!refs.length) return skip("there is no pull request", null);
		if (ctx.dry) return skip("this is a dry run", first);
		if (outputs.ready !== true) return skip(`\`${source}\` didn't report ${first} as complete (\`ready: true\`)`, first);
		const here = refs.filter((r) => r.repo.toLowerCase() === repo.toLowerCase());
		if (!here.length) return skip(`${first} is in another repository`, first);
		for (const ref of here) {
			const pull = readPull(ref);
			if (pull.state === "open") return { pull, others: refs.filter((r) => r !== ref).map((r) => r.url) };
		}
		return skip(`${here.map((r) => r.url).join(" and ")} ${here.length === 1 ? "is" : "are"} closed`, first);
	};

	/** Redaction reads one string at a time, so the finished text is searched again. */
	const noSecrets = (text: string): void => {
		const found = findKnownValue(text, secrets());
		if (found) throw new Error(`the value of ${found} was still in it after redaction`);
	};

	const settings = settingsOf(def, ctx.blueprint.stages[name]);

	/** Stores a review, then what it and the fixes before it mean for the earlier findings. A failure only means the next review covers more. */
	const store = async (plan: Plan, id: string, diff: Pick<ReviewDiff, "base" | "full">, round: number, outcome: ReviewOutcome, findings: Finding[], traceId: string | null): Promise<void> => {
		if (!ctx.viaRelay) return;
		const review = { id, issue, pr: plan.pull.number, run_url: ctx.runUrl, round, base_sha: diff.base, head_sha: plan.head, full_diff: diff.full, outcome, preset: def.settings.preset, trace_id: traceId, settings };
		try {
			const r = await sendRelay("POST", "reviews", "application/json", JSON.stringify({ review, findings }), ctx.relay);
			// 409: the first try of a request that failed on the network was stored after all.
			if (!r.ok && r.status !== 409) throw await refused("reviews", r);
		} catch (e) {
			warn(`Storing the review failed, so the next one may cover more: ${causeText(e)}`);
		}
		await recordOutcomes(plan, plan.open, findings, traceId);
	};

	const fixesSaid = (): FixAnswers => fixAnswers(config.fix ? { fixes: redact(state.outputs?.[config.fix]?.fixes) } : undefined);

	const recordFixes = async (): Promise<void> => {
		const before = previous();
		const fixes = fixesSaid();
		const open = (before?.open_bugs ?? []).filter((b) => fixes.get(b.id)?.changed && fixes.get(b.id)?.commit);
		const ref = pullRefs(before?.pr, repo).find((r) => r.repo.toLowerCase() === repo.toLowerCase());
		if (!ctx.viaRelay || !before || !ref || !open.length) return;
		try {
			const range = { ...pullRange(git, ref.number, readPull(ref).base.ref), reviewed: before.head };
			await sendOutcomes(ref.number, fixOutcomes(open, fixes, (named) => pullCommit(git, named, range)), ctx.relay);
		} catch (e) {
			warn(`Recording the fixes of ${ref.url} failed: ${causeText(e)}`);
		}
	};

	/** What the fixing stage says it fixed, in case `recordFixes` failed (the relay adds nothing twice), then what the review found: the review has the last word. A failed one has no findings. */
	const recordOutcomes = (plan: Omit<Plan, "open">, open: readonly OpenBug[], findings: readonly Finding[], traceId: string | null): Promise<void> =>
		sendOutcomes(plan.pull.number, [...fixOutcomes(open, plan.answers, (named) => pullCommit(git, named, plan)), ...reviewOutcomes(open, findings, plan.answers, traceId)], ctx.relay);

	/** Posts the GitHub review, unless this task already did on this commit, and gives its address. */
	const postReview = (pull: ReviewedPull, report: ReviewReport, commit: string | null, mergeBase: string | null): string => {
		const api = `repos/${repo}/pulls/${pull.number}/reviews`;
		const marker = reviewMarker(taskId(), commit ?? "unknown");
		const pages = parse(PostedReviewPages, JSON.parse(gh(["api", "--paginate", "--slurp", `${api}?per_page=100`]) || "[]"), `GitHub reviews of ${repo}#${pull.number}`);
		// The marker is public, so only a bot's review counts: anyone else could post it to keep ours away.
		const posted = pages.flat().find((r) => r.user?.type === "Bot" && r.body?.includes(marker));
		if (posted) return posted.html_url;
		const send = (review: Record<string, unknown>): string => {
			const text = JSON.stringify(review);
			noSecrets(text);
			return parse(PostedReview, JSON.parse(gh(["api", "-X", "POST", api, "--input", "-"], text) || "{}"), "GitHub created review").html_url;
		};
		let lines: ReturnType<typeof commentable> = new Map();
		try {
			// The lines GitHub shows: those of the whole pull request, not only of this review's diff.
			if (commit && mergeBase) lines = commentable(git(...DIFF, "-U3", git("merge-base", mergeBase, commit).trim(), commit));
		} catch (e) {
			warn(`Reading the diff for line comments failed, so every bug goes in the summary: ${errorText(e)}`);
		}
		const { comments, outside } = splitBugs(report.openBugs, lines);
		try {
			return send({ ...(commit && { commit_id: commit }), event: "COMMENT", body: reviewBody(report, outside, marker), comments });
		} catch (e) {
			if (!comments.length && !commit) throw e;
			// GitHub refuses the whole review for one line, or a commit, that isn't in its diff.
			warn(`GitHub refused the review with line comments, so every bug goes in the summary: ${errorText(e)}`);
			return send({ event: "COMMENT", body: reviewBody(report, report.openBugs, marker) });
		}
	};

	/** The rounds are over: posts the review, marks the pull request ready and hands over. */
	const end = (plan: Pick<Plan, "pull" | "others"> & { mergeBase: string | null }, r: Omit<ReviewReport, "notes" | "dropped">, earlier: readonly Note[] = []): ReviewStep => {
		const { pull } = plan;
		const report: ReviewReport = { ...r, notes: uniqueNotes([...earlier, ...notes]).filter((n) => config.nits || n.verdict !== "nit"), dropped };
		const problems: string[] = [];
		let url: string | null = null;
		try {
			url = postReview(pull, report, report.head, plan.mergeBase);
		} catch (e) {
			warn(`Posting the review on ${pull.html_url} failed: ${errorText(e)}`);
			problems.push("Posting the review on GitHub failed; the run's log says why.");
		}
		if (pull.draft)
			try {
				gh(["pr", "ready", String(pull.number), "--repo", repo]);
			} catch (e) {
				warn(`Marking ${pull.html_url} ready for review failed: ${errorText(e)}`);
				problems.push("Marking the pull request ready for review failed, so it is still a draft.");
			}
		// Still a problem for the requester when a posted review can't be relied on to be seen.
		const listed = problems.length && url && report.openBugs.length ? [...problems, `Open bugs:\n\n${bugList(report.openBugs)}`] : problems;
		return step(def.next, endMessage(report, { pr: pull.html_url, url, problems: listed, others: plan.others }), {
			pr: pull.html_url,
			head: report.head,
			rounds: report.rounds,
			status: report.incomplete ? "incomplete" : report.openBugs.length ? "open_bugs" : "clean",
			...(report.incomplete && { reason: report.incomplete }),
			fixed: report.fixed,
			nits: report.notes.filter((n) => n.verdict === "nit").length,
			pre_existing: report.notes.filter((n) => n.verdict === "pre_existing").length,
			url,
			open_bugs: bugsForState(report.openBugs),
		});
	};

	/** Bugs go back in one batch. */
	const sendBack = (plan: Pick<Plan, "pull">, r: { head: string; rounds: number; fixed: number; open: readonly OpenBug[]; notes: readonly Note[] }): ReviewStep =>
		step(config.fix || def.next, `Review round ${r.rounds} of ${plan.pull.html_url} confirmed ${plural(r.open.length, "bug")}, now going back to \`${config.fix}\`:\n\n${bugList(r.open)}`, {
			pr: plan.pull.html_url,
			head: r.head,
			rounds: r.rounds,
			status: "open_bugs",
			fixed: r.fixed,
			nits: r.notes.filter((n) => n.verdict === "nit").length,
			pre_existing: r.notes.filter((n) => n.verdict === "pre_existing").length,
			url: null,
			open_bugs: bugsForState(r.open),
		});

	/** A try that failed: once more unless the stage's own budget stopped it (the same budget would stop it again), then the task goes on without a complete review. */
	const fail = async (e: unknown, known: { pull: ReviewedPull; others: string[] } | null, plan: Plan | null, diff: ReviewDiff | null, earlier: readonly Note[], traceId: string | null = null): Promise<ReviewStep> => {
		const reason = String(redact(errorText(e))).replace(/\s*\n\s*/g, " ").slice(0, 300);
		const before = previous();
		const budget = e instanceof BudgetStop;
		if (!budget && ++failures < MAX_ATTEMPTS) {
			warn(`The review failed and runs once more: ${reason}`);
			return step(name, "", before, true);
		}
		failures = 0;
		warn(budget ? `The review stopped and isn't tried again: ${reason}` : `The review failed again: ${reason}`);
		const why = budget ? `the review stopped because ${reason}` : `the review failed twice (${reason})`;
		if (!known) return { ...skip(why, before?.pr ?? null), failed: true };
		const rounds = plan?.rounds ?? before?.rounds ?? 0;
		if (plan) await store(plan, randomUUID(), diff ?? { base: plan.mergeBase, full: true }, plan.used + 1, "failed", [], traceId);
		const open = plan?.open ?? before?.open_bugs ?? [];
		return { ...end({ ...known, mergeBase: plan?.mergeBase ?? null }, { openBugs: open, fixed: before?.fixed ?? 0, rounds, head: plan ? plan.reviewed : (before?.head ?? null), incomplete: `${why}.` }, earlier), failed: true };
	};

	const start = async (): Promise<{ step: ReviewStep } | { job: ReviewJob }> => {
		let known: { pull: ReviewedPull; others: string[] } | null = null;
		let plan: Plan | null = null;
		let diff: ReviewDiff | null = null;
		let earlier: Note[] = [];
		let close = () => {};
		try {
			const found = findPull();
			if ("next" in found) return { step: found };
			known = found;
			const { pull, others } = found;
			const before = previous();

			let stored: ReviewsResponse | null = null;
			if (ctx.viaRelay)
				try {
					stored = await readReviews(pull.number, issue, ctx.relay);
				} catch (e) {
					warn(`Reading earlier reviews from the relay failed, so this one covers the whole pull request: ${causeText(e)}`);
				}
			// The issue's other reviews are an earlier task's: this one is a follow-up, with a fresh count.
			const urls = new Set(runEntries(state).map((r) => r.url));
			const mine = (stored?.reviews ?? []).filter((r) => urls.has(r.run_url));
			const finished = mine.filter((r) => r.outcome !== "failed" && r.pr === pull.number);
			earlier = finished.flatMap((r) => notesOf(r.findings));
			const used = roundsUsed({ stored: mine, runs: state.runs, review: name, fix: config.fix });

			const { head, base, mergeBase } = pullRange(git, pull.number, pull.base.ref);

			// A job that died after storing a review left the task state behind it.
			const newest = finished.at(-1);
			const behind = newest && newest.round > (before?.rounds ?? 0) ? newest : null;
			const answers = fixesSaid();
			const open = withReasons(behind ? openFrom(finished) : (before?.open_bugs ?? []), answers);
			const rounds = behind?.round ?? before?.rounds ?? 0;
			const last = stored?.last_reviewed_sha ?? null;
			const reviewed = behind?.head_sha ?? before?.head ?? last;
			plan = { pull, others, head, mergeBase, open, used, rounds, reviewed, answers: behind ? new Map() : answers };
			const fixed = Math.max(before?.fixed ?? 0, behind ? fixedIn(finished) : 0);
			// That job may not have recorded what the review meant for the bugs before it. The relay adds nothing twice.
			if (behind && before) await recordOutcomes({ ...plan, reviewed: before.head, answers }, before.open_bugs, behind.findings, behind.trace_id ?? null);
			if (reviewed === head && rounds > 0) {
				if (behind?.outcome === "fix" && config.fix !== false && used > fixRuns({ runs: state.runs, review: name, fix: config.fix }))
					return { step: sendBack(plan, { head, rounds, fixed, open, notes: earlier }) };
				return { step: end(plan, { openBugs: open, fixed, rounds, head, incomplete: null }, earlier) };
			}

			diff = reviewDiff(checkout, { mergeBase, head, last });
			// A follow-up with nothing new: an earlier task's review covered all of it.
			if (!diff.files.length && !open.length && !diff.full) {
				const nothing = skip("it has no new changes since its last review", pull.html_url, others);
				if (pull.draft) gh(["pr", "ready", String(pull.number), "--repo", repo]);
				return { step: nothing };
			}

			const { [name]: _, ...reports } = state.outputs ?? {};
			const trusted = pull.base.repo.default_branch === pull.base.ref ? base : fetchCommit(git, `refs/heads/${pull.base.repo.default_branch}`);
			const prepared = prepareReview({
				name,
				def,
				repo,
				git,
				pull,
				head,
				diff,
				request: { request: state.request, ...(state.earlier && { earlier_task: state.earlier }), replies: (state.thread ?? []).filter((t) => t.from === "requester").map((t) => t.text), reports },
				...(ctx.current && "issue" in ctx.current && { issue: ctx.current.issue }),
				rules: rulesAt(git, trusted),
				open,
				answers,
			});
			close = prepared.close;
			const { folder } = prepared;

			const now = plan;
			const covered = diff;
			const finish: ReviewJob["finish"] = async (run, taskLimit) => {
				const traceId = run.trace?.id ?? null;
				try {
					const results = readRun(run, () => readFindings(folder, config, open, redact));
					noSecrets(JSON.stringify(results.findings));
					failures = 0;
					dropped += results.dropped;
					const { findings } = results;
					const id = randomUUID();
					const round = used + 1;
					const bugs = openBugsOf({ id, round }, findings, open);
					const allFixed = fixed + open.filter((b) => !bugs.some((x) => x.id === b.id)).length;
					const next = chooseRoute(bugs.length, used, config, def.next);
					const back = next !== def.next;
					await store(now, id, covered, round, back ? "fix" : "done", findings, traceId);
					notes.push(...notesOf(findings));
					if (back) return sendBack(now, { head, rounds: round, fixed: allFixed, open: bugs, notes: uniqueNotes([...earlier, ...notes]) });
					return end(now, { openBugs: bugs, fixed: allFixed, rounds: round, head, incomplete: null }, earlier);
				} catch (e) {
					// A raise gives the next try a higher limit, so this isn't a failed try: the budget check before it
					// asks for one. Each try spends some of the task's budget, so this can't go on for ever.
					if (taskLimit && e instanceof BudgetStop && run.cost > 0) {
						warn(`The review stopped at what was left of the task's budget, and runs again when there is enough: ${String(redact(e.message))}`);
						return step(name, "", previous(), true);
					}
					return await fail(e, { pull, others }, now, covered, earlier, traceId);
				}
			};
			return {
				job: {
					prompt: prepared.prompt,
					worker: def.worker,
					options: prepared.options,
					finish,
					close: () => close(),
				},
			};
		} catch (e) {
			close();
			return { step: await fail(e, known, plan, diff, earlier) };
		}
	};

	return { start, recordFixes };
}

/** The open bugs after this task's stored reviews, oldest first: each review's bugs replace the ones before. */
function openFrom(reviews: readonly StoredReview[]): OpenBug[] {
	return reviews.reduce<OpenBug[]>((open, r) => openBugsOf(r, r.findings, open), []);
}
