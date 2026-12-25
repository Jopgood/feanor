// GitHub Issues as an integration (src/types/integration.ts): a task's origin is its tracking issue,
// so its messages are comments there and its steps are sub-issues. GitHub itself (the repository,
// Actions, pull requests) is Feanor's core, in github-app.ts and config.ts.
import { isMention } from "../../../runner/mention.ts";
import { parse } from "../../../runner/schemas/parse.ts";
import { parseBody } from "../body.ts";
import { installationToken } from "../config.ts";
import { StatusError } from "../errors.ts";
import { verifyGithub } from "../github-app.ts";
import { errorData, logIn } from "../log.ts";
import { IssueCommentEvent, IssuesEvent } from "../schemas/github-webhooks.ts";
import { CreatedSubIssue } from "../schemas/github.ts";
import type { Access } from "../types/access.ts";
import type { LogScope } from "../types/activity.ts";
import type { Env } from "../types/env.ts";
import type { CallContext, FactoryEvent, Flag, Integration, IntegrationTask, Origin, OutboundMessage, StepRef, StepTask, WebhookCall, Emit } from "../types/integration.ts";
import { badSignature } from "../webhooks.ts";

const LABEL = "factory";
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** Calls the repository's API with an installation token, a POST when there is a body; throws GitHub's status when it refuses. */
async function send(env: Env, access: Access, repo: string, path: string, body?: Record<string, unknown>): Promise<Response> {
	const token = await installationToken(env, access, repo);
	const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
		method: body ? "POST" : "GET",
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "application/vnd.github+json",
			"Content-Type": "application/json",
			"User-Agent": "feanor-relay",
		},
		...(body && { body: JSON.stringify(body) }),
	});
	if (!r.ok) throw new Error(`${path} in ${repo}: ${r.status}`);
	return r;
}

const issueId = async (env: Env, access: Access, repo: string, issue: number): Promise<number> =>
	parse(CreatedSubIssue, await (await send(env, access, repo, `issues/${issue}`)).json(), `GitHub issue #${issue}`).id;

/** The tracking issue `origin` is, or a refusal. */
function issueOf(origin: Origin): number {
	if (!origin.issue) throw new StatusError(404, "the task has no tracking issue");
	return origin.issue;
}

/**
 * What an `issues` or `issue_comment` webhook asks of the factory, or null: the `factory` label on an
 * issue, or a comment by someone who can write to the repository. These are the runner's own rules
 * (`resolveTask` in run-stage.ts). A comment without a mention is a reply; only the task's state says
 * whether anything waits for one.
 */
export function eventOf(name: string | null, json: unknown): FactoryEvent | null {
	const event = (kind: FactoryEvent["kind"], repo: string, i: IssuesEvent["issue"], author: string, text: string): FactoryEvent => ({
		kind,
		origin: { integration: "github", repo: repo.toLowerCase(), issue: i.number, ref: String(i.number), session: null, thread: null },
		via: null,
		author,
		text,
		attachments: [],
		item: { label: `#${i.number}`, url: i.html_url, title: i.title, description: i.body ?? "", author: i.user.login },
	});
	if (name === "issues") {
		const p = parseBody(IssuesEvent, json, "GitHub issues webhook");
		if (p.action !== "labeled" || p.label?.name !== LABEL) return null;
		return event("requested", p.repository.full_name, p.issue, p.issue.user.login, "");
	}
	if (name === "issue_comment") {
		const p = parseBody(IssueCommentEvent, json, "GitHub issue_comment webhook");
		const { user, author_association, body } = p.comment;
		if (p.action !== "created" || user.type === "Bot" || !TRUSTED.has(author_association)) return null;
		return event(isMention(body) ? "requested" : "replied", p.repository.full_name, p.issue, user.login, body);
	}
	return null;
}

/**
 * Issues and comments as inputs. No route calls it yet: a repository's caller workflow starts these
 * runs itself, on its `issues` and `issue_comment` triggers, so emitting them too would start each
 * task twice.
 */
async function webhook({ request, env, body, ctx }: WebhookCall, emit: Emit): Promise<Response> {
	if (!verifyGithub(env.GITHUB_WEBHOOK_SECRET, request.headers.get("x-hub-signature-256"), body)) return badSignature(env, ctx, "github");
	const event = eventOf(request.headers.get("x-github-event"), JSON.parse(body));
	if (!event) return new Response("ignored");
	const { repo, issue } = event.origin;
	const scope: LogScope = { ctx, source: "github", ids: { integration: "github", repo, issue, delivery_id: request.headers.get("x-github-delivery")?.slice(0, 200) ?? null } };
	await emit(event, scope);
	return new Response("dispatched", { status: 202 });
}

const comment = async (env: Env, access: Access, repo: string, issue: number, body: string): Promise<void> => {
	await send(env, access, repo, `issues/${issue}/comments`, { body });
};

export const github: Integration = {
	name: "github",
	displayName: "GitHub",
	can: { start: true, converse: true, output: false, steps: true, attachments: false, reread: false },
	webhook,
	async post({ env, access }: CallContext, origin: Origin, message: OutboundMessage): Promise<void> {
		const options = message.kind === "question" ? (message.options ?? []) : [];
		const choices = options.map((o) => `- ${o.label}`).join("\n");
		await comment(env, access, origin.repo, issueOf(origin), choices ? `${message.text}\n\n${choices}` : message.text);
	},
	/** Links each step's tracking issue under the task's as a sub-issue. It creates and edits no issue. */
	async mirrorSteps({ env, access, scope }: CallContext, origin: Origin, steps: StepTask[], made): Promise<StepRef[]> {
		const parent = issueOf(origin);
		const linked: StepRef[] = [];
		try {
			for (const [i, { title, issue, ref }] of steps.entries()) {
				if (ref) continue;
				if (!issue) throw new StatusError(400, "the step has no tracking issue");
				// GitHub takes the issue's ID here, not its number.
				const sub_issue_id = issue.id ?? (await issueId(env, access, origin.repo, issue.number));
				await send(env, access, origin.repo, `issues/${parent}/sub_issues`, { sub_issue_id });
				const step: StepRef = { step: i + 1, title, ref: String(issue.number), identifier: `#${issue.number}`, url: issue.url };
				linked.push(step);
				await made?.(step);
			}
			return linked;
		} catch (e) {
			if (e instanceof StatusError) throw e;
			logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't link the sub-issues on GitHub", data: errorData("github sub-issues", e) });
			throw new StatusError(502, "github request failed");
		}
	},
	describe(row) {
		if (!row.repo || !row.issue) return null;
		return { label: `${row.repo}#${row.issue}`, url: `https://github.com/${row.repo}/issues/${row.issue}` };
	},
	/** A comment on the tracking issue. */
	async notify(env: Env, access: Access, task: IntegrationTask, flag: Flag): Promise<void> {
		const { repo, issue } = task;
		if (!repo || !issue) throw new Error("the task has no tracking issue");
		await comment(env, access, repo, issue, `**Feanor · watchdog**\n\n${flag.message}`);
	},
};
