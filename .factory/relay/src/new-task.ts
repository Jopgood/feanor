// New task (specs/integrations.md, behavior 2): a task asked for in the console. It creates the
// tracking issue, records the console as the task's origin and starts the first run, as an
// integration's request does. Until that run saves the task's state, the origin's row is what shows
// the task in the console (`pendingState`), so one whose run never started can be tried again.
import { parse } from "../../runner/schemas/parse.ts";
import type { TaskState } from "../../runner/schemas/state.ts";
import { claimUploads } from "./data/uploads.ts";
import { saveOrigin } from "./data/origins.ts";
import { StatusError } from "./errors.ts";
import { CreatedIssue, IssueText } from "./schemas/github.ts";
import type { NewTaskBody } from "./schemas/api.ts";
import type { UserAccess } from "./types/access.ts";
import type { GitHubClient } from "./types/api.ts";
import type { Env } from "./types/env.ts";
import type { FactoryEvent, Origin } from "./types/integration.ts";
import { uploadsIn } from "./uploads.ts";

export const CONSOLE = "console";
/** GitHub's limit on an issue's title. */
const MAX_TITLE = 256;
/** A dispatch's payload holds the description and can be 64 KB at most. */
const MAX_DESCRIPTION = 40_000;
/** How long a new task's first run may take to show before the task reads as not started. */
const START_WITHIN_MS = 60_000;

/** The origin of a task that is asked and answered only in the console. */
export const consoleOrigin = (repo: string, issue: number): Origin & { ref: string } => ({
	integration: CONSOLE, repo, issue, ref: `${repo.toLowerCase()}#${issue}`, session: null, thread: null, account: null,
});

const INTRO = "Tracking issue for a task asked in the Feanor console by ";

/** The tracking issue's text. GitHub can't read the console's private images, so it links to them instead of showing broken ones. */
export function issueBody(author: string, description: string, images: string[]): string {
	const urls = new Set(images);
	const linked = description.replace(/!\[([^\]\n]*)\]\(([^()\s]+)\)/g, (all, alt: string, url: string) => (urls.has(url) ? `[${alt || "image"}](${url})` : all));
	return `${INTRO}${author}.\n\n${linked}`.trim();
}

/** The description in a tracking issue `issueBody` wrote. */
const descriptionIn = (body: string): string => (body.startsWith(INTRO) ? body.slice(body.indexOf("\n\n") < 0 ? body.length : body.indexOf("\n\n") + 2) : body);

function requested(origin: Origin, author: string, issue: { title: string; html_url: string }, description: string, console: string): FactoryEvent {
	return {
		kind: "requested",
		origin,
		via: null,
		author,
		text: "",
		attachments: uploadsIn(description, console, origin.repo).map((u) => u.url),
		item: { label: `#${origin.issue}`, url: issue.html_url, title: issue.title, description, author },
	};
}

/**
 * Creates the tracking issue for `body` in `repo` and returns the event that starts its task. `at` is the
 * console's origin, where the description's images are.
 */
export async function createTask(env: Env, access: UserAccess, gh: GitHubClient, repo: string, body: NewTaskBody, at: string): Promise<FactoryEvent> {
	const title = body.title.trim();
	const description = body.description?.trim() ?? "";
	if (!title) throw new StatusError(400, "Give the task a title.");
	if (title.length > MAX_TITLE) throw new StatusError(400, `The title can be at most ${MAX_TITLE} characters.`);
	if (description.length > MAX_DESCRIPTION) throw new StatusError(400, `The description can be at most ${MAX_DESCRIPTION.toLocaleString("en-US")} characters.`);
	const images = uploadsIn(description, at, repo);
	const sent = { title, body: issueBody(access.login, description, images.map((i) => i.url)) };
	const r = await gh.send(`/repos/${repo}/issues`, { method: "POST", body: sent });
	const issue = parse(CreatedIssue, await r.json(), "GitHub created issue");
	const origin = consoleOrigin(repo, issue.number);
	await saveOrigin(access, env.DB, origin);
	await claimUploads(access, env.DB, repo, issue.number, images.map((i) => i.id));
	return requested(origin, access.login, { title, html_url: issue.html_url }, description, at);
}

/** The same event again, from the tracking issue, for a task whose first run never started. */
export async function askAgain(gh: GitHubClient, repo: string, issue: number, author: string, at: string): Promise<FactoryEvent> {
	const found = parse(IssueText, await gh.json(`/repos/${repo}/issues/${issue}`), `GitHub issue #${issue}`);
	return requested(consoleOrigin(repo, issue), author, found, descriptionIn(found.body ?? ""), at);
}

/** The state of a task whose first run hasn't saved one: starting for a minute, then not started. `start` is the blueprint's first stage, and `from` its origin, for a step, whose page there its request names. */
export function pendingState(issue: { number: number; createdAt?: string | undefined }, active: boolean, start: string, now: number = Date.now(), from: { integration: string; url: string | null } = { integration: CONSOLE, url: null }): { state: TaskState; running: boolean } {
	const running = active || now - Date.parse(issue.createdAt ?? "") < START_WITHIN_MS;
	const error = "The task's first run didn't start, or ended before it began the task. Check the repository's factory workflow and its Claude secret, then retry.";
	return {
		state: { issue: issue.number, origin: { integration: from.integration }, ...(from.url && { request: `URL: ${from.url}` }), next: start, ...(running ? {} : { failed: { stage: start, error } }) },
		running,
	};
}
