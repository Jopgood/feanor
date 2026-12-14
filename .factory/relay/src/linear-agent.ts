// Feanor as a Linear agent (hosted mode): the "Add to Linear" install and the
// `POST /linear-agent` webhook for agent sessions.
//
// Payload shapes follow Linear's agent docs and are not yet verified against a
// live workspace: agentSession.{id,issue,comment,creator}, agentActivity,
// organizationId, appUserId, and the `Linear-Delivery` header.
import { activityFor } from "../../runner/activity.ts";
import { parse } from "../../runner/schemas/parse.ts";
import type { Activity, StageReport } from "../../runner/types/task.ts";
import { cancelRunsWith } from "./api.ts";
import { parseBody } from "./body.ts";
import { agentConfig, exchangeCode, githubAuth, saveWorkspace } from "./config.ts";
import { first } from "./db.ts";
import { claimDelivery, finishDelivery, forgetDelivery } from "./deliveries.ts";
import { sendDispatch } from "./dispatch.ts";
import { badSignature, verifyLinear } from "./index.ts";
import { errorData, logIn, withIds, word } from "./log.ts";
import { SessionRow, RepoRow } from "./schemas/d1.ts";
import { CreatedIssue, Issue } from "./schemas/github.ts";
import {
	GraphQLResponse,
	IssueAttachments,
	IssueScope,
	IssueStates,
	LinearWebhook,
	OrganizationViewer,
} from "./schemas/linear.ts";
import type { Actor, AgentSession, SessionIssue } from "./schemas/linear.ts";
import { consoleCookieWithOrg, readConsoleSession } from "./console-auth.ts";
import { ADD_PROJECT } from "./github-install.ts";
import type { LogScope } from "./types/activity.ts";
import type { AgentConfig, GitHubAuth } from "./types/config.ts";
import type { Env } from "./types/env.ts";

const SCOPES = "read,write,app:assignable,app:mentionable";
const text = (s: string, status = 200) => new Response(s, { status });

/** A Linear GraphQL call: its `data`, for the caller to parse with the query's schema. */
export async function gql(token: string, query: string, variables: Record<string, unknown> = {}): Promise<unknown> {
	const r = await fetch("https://api.linear.app/graphql", {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
		body: JSON.stringify({ query, variables }),
	});
	const json = parse(GraphQLResponse, await r.json(), "Linear GraphQL response");
	if (!r.ok || json.errors) throw new Error(JSON.stringify(json.errors ?? r.status));
	return json.data;
}

/**
 * Posts an agent activity: `{type: thought|elicitation|response|error, body}`.
 * An elicitation with options carries Linear's `select` signal, so the session
 * shows them as choices; a picked one comes back as an ordinary `prompted` reply.
 */
export const postActivity = (token: string, sessionId: string, { type, body, options }: Activity): Promise<unknown> =>
	gql(
		token,
		"mutation($i:AgentActivityCreateInput!){agentActivityCreate(input:$i){success}}",
		{
			i: {
				agentSessionId: sessionId,
				content: { type, body },
				...(type === "elicitation" && options?.length && { signal: "select", signalMetadata: { options } }),
			},
		},
	);

/** Maps a stage result to an activity and posts it. */
export const postStageActivity = (token: string, sessionId: string, stage: StageReport): Promise<unknown> =>
	postActivity(token, sessionId, activityFor(stage));

// ---------- install ----------

export async function handleInstall(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const redirect = `${url.origin}/install/linear/callback`;
	if (url.pathname === "/install/linear") {
		const state = crypto.randomUUID();
		const q = new URLSearchParams({
			client_id: env.LINEAR_CLIENT_ID ?? "",
			redirect_uri: redirect,
			response_type: "code",
			scope: SCOPES,
			actor: "app",
			state,
		});
		return new Response(null, {
			status: 302,
			headers: {
				Location: `https://linear.app/oauth/authorize?${q}`,
				"Set-Cookie": `feanor_oauth=${state}; HttpOnly; Secure; SameSite=Lax; Path=/install/linear; Max-Age=600`,
			},
		});
	}
	if (url.pathname === "/install/linear/callback") {
		const code = url.searchParams.get("code");
		const cookie = /feanor_oauth=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
		if (!code || !cookie || cookie !== url.searchParams.get("state"))
			return text("bad install request", 400);
		const t = await exchangeCode(env, code, redirect);
		const { organization, viewer } = parse(
			OrganizationViewer,
			await gql(t.access_token, "{ organization { id name } viewer { id } }"),
			"Linear organization",
		);
		await saveWorkspace(env, organization.id, viewer.id, t);
		const headers = new Headers({ Location: ADD_PROJECT });
		// A console user who adds Feanor to Linear is connected to that workspace too.
		const console_ = readConsoleSession(env, request);
		if (console_) headers.append("Set-Cookie", consoleCookieWithOrg(env, console_, organization.id));
		return new Response(null, { status: 302, headers });
	}
	return text("not found", 404);
}

/** Deletes a workspace's stored token and its links. */
export async function removeWorkspace(env: Env, org: string): Promise<void> {
	await env.DB.prepare("DELETE FROM links WHERE linear_org_id = ?").bind(org).run();
	await env.DB.prepare("DELETE FROM workspaces WHERE linear_org_id = ?").bind(org).run();
}

// ---------- webhook ----------

const GITHUB_URL = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/;

/**
 * The repository a Linear issue's work goes to: the link for its team and
 * project, else the link for its whole team. Null when neither is linked.
 */
export async function repoFor(env: Env, cfg: AgentConfig, org: string, issueId: string): Promise<string | null> {
	const { issue } = parse(
		IssueScope,
		await gql(cfg.appToken, "query($id:String!){issue(id:$id){team{id} project{id}}}", { id: issueId }),
		"Linear issue scope",
	);
	const row = await first(
		RepoRow,
		env.DB.prepare(
			`SELECT repo FROM links WHERE linear_org_id = ? AND linear_team_id = ? AND linear_project_id IN (?, '')
		 ORDER BY linear_project_id DESC LIMIT 1`,
		).bind(org, issue.team.id, issue.project?.id ?? ""),
		"links",
	);
	return row?.repo ?? null;
}

/**
 * Moves an issue still in Backlog or Unstarted to its team's first started
 * state (lowest position), so the board shows Feanor is on it. Started,
 * completed and canceled issues are left where they are: never backwards.
 * Failures are logged and never stop the run.
 */
async function startIssue(env: Env, scope: LogScope, cfg: AgentConfig, issueId: string): Promise<void> {
	try {
		const { issue } = parse(
			IssueStates,
			await gql(
				cfg.appToken,
				'query($id:String!){issue(id:$id){state{type} team{states(filter:{type:{eq:"started"}}){nodes{id position}}}}}',
				{ id: issueId },
			),
			"Linear issue states",
		);
		if (!["backlog", "unstarted"].includes(issue.state?.type ?? "")) return;
		const [first] = [...issue.team.states.nodes].sort((a, b) => a.position - b.position);
		if (!first) return;
		await gql(cfg.appToken, "mutation($id:String!,$s:String!){issueUpdate(id:$id,input:{stateId:$s}){success}}", {
			id: issueId,
			s: first.id,
		});
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: "Couldn't move the Linear issue to started", data: errorData("start issue", e) });
	}
}

/** The tracking issue for a Linear issue in `repo`: from its attachments, else a new one. */
async function trackingIssue(cfg: AgentConfig, issue: SessionIssue, { repo, token }: GitHubAuth): Promise<number> {
	const [attached] = await attachedIssues(cfg, issue.id, repo);
	if (attached !== undefined) return attached;
	const r = await fetch(`https://api.github.com/repos/${repo}/issues`, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" },
		body: JSON.stringify({
			title: `${issue.identifier} ${issue.title}`,
			body: `Tracking issue for Linear [${issue.identifier}](${issue.url}), opened by Feanor.\n\n${issue.description ?? ""}`,
		}),
	});
	if (!r.ok) throw new Error(`create tracking issue: ${r.status}`);
	const created = parse(CreatedIssue, await r.json(), "GitHub created issue");
	await gql(cfg.appToken, "mutation($i:AttachmentCreateInput!){attachmentCreate(input:$i){success}}", {
		i: { issueId: issue.id, url: created.html_url, title: `GitHub #${created.number}` },
	});
	return created.number;
}

// Repository names are stored lowercase, as the runner routes look them up.
async function remember(env: Env, issue: string, repo: string, number: number, session: string): Promise<void> {
	await env.DB.prepare(
		`INSERT INTO sessions (linear_issue_id, repo, tracking_issue, agent_session_id) VALUES (?1,?2,?3,?4)
		 ON CONFLICT(linear_issue_id) DO UPDATE SET tracking_issue = ?3, agent_session_id = ?4`,
	).bind(issue, repo.toLowerCase(), number, session).run();
}

const ghHeaders = (token: string) => ({
	Authorization: `Bearer ${token}`,
	Accept: "application/vnd.github+json",
	"User-Agent": "feanor-relay",
});

/** The issue numbers in `repo` that a Linear issue's attachments link to, in order. */
async function attachedIssues(cfg: AgentConfig, issueId: string, repo: string): Promise<number[]> {
	const { issue } = parse(
		IssueAttachments,
		await gql(cfg.appToken, "query($id:String!){issue(id:$id){attachments{nodes{url}}}}", { id: issueId }),
		"Linear issue attachments",
	);
	const found: number[] = [];
	for (const a of issue.attachments.nodes) {
		const m = GITHUB_URL.exec(a.url);
		if (m && m[1]?.toLowerCase() === repo.toLowerCase()) found.push(Number(m[2]));
	}
	return found;
}

/** A task's row in `sessions`: its repository and tracking issue. */
const sessionOf = (env: Env, issueId: string) =>
	first(SessionRow, env.DB.prepare("SELECT repo, tracking_issue FROM sessions WHERE linear_issue_id = ?").bind(issueId), "sessions");

/** The tracking issue of a Linear issue Feanor already worked on: its session, else its attachment. */
async function existingTracking(
	env: Env,
	cfg: AgentConfig,
	org: string,
	issueId: string,
): Promise<{ repo: string; number: number | null } | null> {
	const known = await sessionOf(env, issueId);
	if (known) return { repo: known.repo, number: known.tracking_issue };
	const repo = await repoFor(env, cfg, org, issueId);
	if (!repo) return null;
	const [number] = await attachedIssues(cfg, issueId, repo);
	return number === undefined ? null : { repo, number };
}

/**
 * A linked Linear issue became Done or Canceled: close its tracking issue as
 * completed or not planned. A tracking issue that is already closed is left alone.
 */
async function closeFinished(env: Env, cfg: AgentConfig, p: LinearWebhook, issue: { id: string; identifier?: string | null | undefined }, done: boolean): Promise<Response> {
	const found = await existingTracking(env, cfg, p.organizationId, issue.id);
	if (!found) return text("ignored: no tracking issue");
	const { token } = await githubAuth(env, found.repo);
	const url = `https://api.github.com/repos/${found.repo}/issues/${found.number}`;
	const current = await fetch(url, { headers: ghHeaders(token) });
	if (!current.ok) throw new Error(`get tracking issue: ${current.status}`);
	if (parse(Issue, await current.json(), "GitHub tracking issue").state === "closed") return text("ignored: already closed");
	const label = issue.identifier ?? "The Linear issue";
	const comment = await fetch(`${url}/comments`, {
		method: "POST",
		headers: ghHeaders(token),
		body: JSON.stringify({
			body: done
				? `${label} is done in Linear, so Feanor closed this tracking issue.`
				: `${label} was canceled in Linear, so Feanor closed this tracking issue as not planned.`,
		}),
	});
	if (!comment.ok) throw new Error(`comment on tracking issue: ${comment.status}`);
	const r = await fetch(url, {
		method: "PATCH",
		headers: ghHeaders(token),
		body: JSON.stringify({ state: "closed", state_reason: done ? "completed" : "not_planned" }),
	});
	if (!r.ok) throw new Error(`close tracking issue: ${r.status}`);
	return text("closed");
}

/** Stop: halts the issue's task and its runs, starts no stage, and tells the session. */
async function stopSession(env: Env, scope: LogScope, cfg: AgentConfig, s: AgentSession, issue: SessionIssue, actor: Actor | null | undefined): Promise<Response> {
	let body = "Stopped. Reply or mention Feanor to start again.";
	try {
		const known = await sessionOf(env, issue.id);
		if (known) {
			scope = withIds(scope, { repo: known.repo, issue: known.tracking_issue });
			// console-stop marks the task stopped; cancelling the runs halts spend now.
			const r = await sendDispatch(env, "console-stop", {
				issue: known.tracking_issue,
				actor: actor?.name ?? "a Linear member",
			}, known.repo, scope);
			if (!r.ok) throw new Error(`dispatch ${r.status}`);
			const { token } = await githubAuth(env, known.repo);
			await cancelRunsWith(token, known.repo, known.tracking_issue);
		} else
			// A row on the session all the same, so the watchdog doesn't read the stop as unanswered.
			logIn(env, scope, { kind: "webhook.ignored", level: "info", outcome: "skipped", message: "Ignored a Linear stop: no task to stop", data: { event: "AgentSessionEvent", action: "prompted", reason: "no task to stop" } });
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't confirm a stop from Linear", data: errorData("stop session", e) });
		body = "Feanor could not confirm the stop. Check the relay's logs, or stop the run in the console.";
	}
	await postActivity(cfg.appToken, s.id, { type: "response", body }).catch(() => {});
	return text("stopped");
}

/**
 * Runs a delivery's work after answering, so Linear's webhook timeout (about 5 s) can't cancel it:
 * when Linear hangs up, Cloudflare stops a request's unfinished work, unless it is in `waitUntil`.
 * The delivery is marked done when the work ends, or forgotten when it fails (5xx), so Linear's
 * retry gets through. Without a `ctx` (some tests) the work runs before answering.
 */
function inBackground(env: Env, scope: LogScope, delivery: string, work: () => Promise<Response>): Response | Promise<Response> {
	const done = work()
		.catch((e: unknown) => {
			logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Failed to handle a Linear delivery", data: errorData("linear-agent", e) });
			return text("failed", 500);
		})
		.then(async (r) => {
			await (r.status >= 500 ? forgetDelivery(env, delivery) : finishDelivery(env, delivery));
			logIn(env, scope, { kind: "webhook.received", level: "debug", outcome: r.status >= 500 ? "failed" : "ok", message: `Finished a Linear delivery with ${r.status}`, data: {} });
			return r;
		});
	if (!scope.ctx) return done;
	scope.ctx.waitUntil(done);
	return text("accepted", 202);
}

export async function handleAgent(request: Request, env: Env, body: string, ctx?: ExecutionContext): Promise<Response> {
	const secret = env.LINEAR_AGENT_WEBHOOK_SECRET;
	if (!verifyLinear(secret, request.headers.get("linear-signature"), body))
		return badSignature(env, ctx, "linear");
	const p = parseBody(LinearWebhook, JSON.parse(body), "Linear webhook");
	const delivery =
		request.headers.get("linear-delivery") ??
		`${p.type}:${p.action}:${p.agentSession?.id ?? p.data?.id}:${p.agentActivity?.id ?? p.webhookTimestamp}`;
	// The IDs every row of this delivery gets. Linear's names, never its text.
	const event = { event: word(p.type), action: word(p.action) };
	const scope: LogScope = {
		ctx,
		source: "linear",
		ids: {
			integration: "linear",
			account: p.organizationId,
			delivery_id: delivery.slice(0, 200),
			external_session: p.agentSession?.id ?? null,
			external_ref: p.agentSession?.issue?.identifier ?? p.data?.identifier ?? null,
		},
	};
	const ignore = (reason: string, level: "info" | "warn" = "info") => {
		logIn(env, scope, { kind: "webhook.ignored", level, outcome: "skipped", message: `Ignored a Linear webhook: ${reason}`, data: { ...event, reason } });
		return reason;
	};
	// Uninstalling the app revokes its OAuth grant: drop the token and the links.
	if (p.type === "OAuthApp" && p.action === "revoked") {
		logIn(env, scope, { kind: "webhook.received", level: "info", outcome: "ok", message: "Linear revoked Feanor's access: removed the workspace", data: event });
		await removeWorkspace(env, p.organizationId);
		return text("removed");
	}
	const cfg = await agentConfig(env, p.organizationId);
	if (!cfg) return text(ignore("unknown workspace", "warn"), 202);
	if (!(await claimDelivery(env, delivery))) return text(ignore("duplicate"));
	logIn(env, scope, { kind: "webhook.received", level: "info", outcome: "ok", message: `Received a Linear ${event.event ?? "webhook"}${event.action ? ` (${event.action})` : ""}`, data: event });
	const origin = new URL(request.url).origin;
	return inBackground(env, scope, delivery, () => handleEvent(env, scope, cfg, p, origin, ignore));
}

/** A claimed delivery's work: closing a finished issue's tracking issue, or an agent session event. */
async function handleEvent(
	env: Env,
	scope: LogScope,
	cfg: AgentConfig,
	p: LinearWebhook,
	origin: string,
	ignore: (reason: string, level?: "info" | "warn") => string,
): Promise<Response> {
	const s = p.agentSession;
	const activity = p.agentActivity;

	// Done and Canceled close the tracking issue; every other issue event is ignored.
	const data = p.data;
	if (
		p.type === "Issue" && p.action === "update" && data?.id &&
		["completed", "canceled"].includes(data.state?.type ?? "") && p.updatedFrom && "stateId" in p.updatedFrom
	) {
		try {
			const r = await closeFinished(env, cfg, p, { id: data.id, identifier: data.identifier }, data.state?.type === "completed");
			const said = await r.clone().text(); // closeFinished's own words
			if (said.startsWith("ignored: ")) ignore(said.slice("ignored: ".length));
			return r;
		} catch (e) {
			logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't close the tracking issue of a finished Linear issue", data: errorData("close tracking issue", e) });
			return text("close failed", 502);
		}
	}

	if (p.type !== "AgentSessionEvent" || !s?.issue) {
		ignore("not an agent session event");
		return text("ignored");
	}
	const issue = s.issue;

	const actor = p.action === "prompted" ? (activity?.user ?? s.creator) : s.creator;
	const actorId = actor?.id ?? activity?.userId ?? s.creatorId;
	if (actor?.guest) return text(`ignored: ${ignore("guest")}`);
	if (actorId && actorId === (cfg.appUserId ?? p.appUserId)) return text(`ignored: ${ignore("own")}`);
	if (p.action !== "created" && p.action !== "prompted") {
		ignore("not created or prompted");
		return text("ignored");
	}

	// Linear's Stop button arrives as a prompted event carrying a stop signal.
	if (p.action === "prompted" && activity?.signal === "stop") return stopSession(env, scope, cfg, s, issue, actor);

	// Linear shows an agent as unresponsive after ~10 s: answer first.
	await postActivity(cfg.appToken, s.id, {
		type: "thought",
		body: p.action === "created" ? "Feanor is on it." : "Got your reply.",
	}).catch((e: unknown) => logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: "Couldn't post the first activity to the Linear session", data: errorData("first activity", e) }));

	try {
		// A task stays in the repository it started in, even if its links change later.
		const known = await sessionOf(env, issue.id);
		const repo = known?.repo ?? (await repoFor(env, cfg, p.organizationId, issue.id));
		if (!repo) {
			ignore("team not linked", "warn");
			await postActivity(cfg.appToken, s.id, {
				type: "response",
				body: `This issue's team isn't linked to a repository, so Feanor can't work on it. Link it under Add a project in the console (${origin}/#/add), then mention Feanor again.`,
			}).catch(() => {});
			return text("not linked");
		}
		scope = withIds(scope, { repo });
		await startIssue(env, scope, cfg, issue.id);
		// One installation token for every GitHub call below.
		const auth = await githubAuth(env, repo);
		const number = known?.tracking_issue ?? (await trackingIssue(cfg, issue, auth));
		scope = withIds(scope, { issue: number });
		await remember(env, issue.id, repo, number, s.id);
		// Picked up again after being finished: a closed tracking issue reopens.
		await fetch(`https://api.github.com/repos/${repo}/issues/${number}`, {
			method: "PATCH",
			headers: ghHeaders(auth.token),
			body: JSON.stringify({ state: "open" }),
		}).catch((e: unknown) => logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: "Couldn't reopen the tracking issue", data: errorData("reopen tracking issue", e) }));
		const reply =
			p.action === "prompted" ? (activity?.content?.body ?? activity?.body ?? "") : (s.comment?.body ?? "");
		const r = await sendDispatch(env, "linear-agent", {
			issue: number,
			session: s.id,
			action: p.action,
			author: actor?.name ?? "a Linear member",
			reply: reply.slice(0, 50000),
			linear: {
				id: issue.id,
				identifier: issue.identifier,
				url: issue.url,
				title: issue.title,
				description: (issue.description ?? "").slice(0, 50000),
				creator: s.creator?.name ?? "unknown",
			},
		}, auth, scope);
		if (r.ok) return text("dispatched", 202);
		throw new Error(`dispatch ${r.status}`);
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't start a run for a Linear session", data: errorData("agent session", e) });
		await postActivity(cfg.appToken, s.id, {
			type: "error",
			body: "Feanor could not start the run. Check the relay's logs and try again.",
		}).catch(() => {});
		return text("dispatch failed", 502);
	}
}
