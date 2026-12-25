// Linear's agent webhook (`POST /linear-agent`): agent sessions, finished issues and uninstalls.
//
// Payload shapes follow Linear's agent docs and are not yet verified against a
// live workspace: agentSession.{id,issue,comment,creator}, agentActivity,
// organizationId, appUserId, and the `Linear-Delivery` header.
import { createHmac, timingSafeEqual } from "node:crypto";
import { parse } from "../../../../runner/schemas/parse.ts";
import { parseBody } from "../../body.ts";
import { githubAuth } from "../../config.ts";
import { deleteAccountRoutes, deleteConnection, repoForScope, routedAccounts } from "../../data/connections.ts";
import { claimDelivery, finishDelivery, forgetDelivery } from "../../data/deliveries.ts";
import { originOfRef, saveOrigin } from "../../data/origins.ts";
import { errorData, logIn, withIds, word } from "../../log.ts";
import { CreatedIssue, Issue } from "../../schemas/github.ts";
import { IssueAttachments, IssueScope, IssueStates, LinearWebhook, SignedBody } from "../../schemas/linear.ts";
import type { Actor, AgentSession, SessionIssue } from "../../schemas/linear.ts";
import type { Access } from "../../types/access.ts";
import type { LogScope, WebhookRows } from "../../types/activity.ts";
import type { GitHubAuth } from "../../types/config.ts";
import type { Env } from "../../types/env.ts";
import type { Emit, Origin, WebhookCall } from "../../types/integration.ts";
import type { AgentConfig } from "../../types/linear.ts";
import { badSignature } from "../../webhooks.ts";
import { uploadsIn } from "./attachment.ts";
import { gql, postActivity } from "./client.ts";
import { agentConfig, LINEAR, workspace } from "./config.ts";
import { scopeId } from "./scopes.ts";

const TOLERANCE_MS = 60_000;
const text = (s: string, status = 200) => new Response(s, { status });

export function verifyLinear(secret: string | undefined, signature: string | null, body: string, now: number = Date.now()): boolean {
	if (!secret || !signature) return false;
	const expected = Buffer.from(
		createHmac("sha256", secret).update(body).digest("hex"),
	);
	const actual = Buffer.from(signature);
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
		return false;
	// Signed but without a numeric timestamp: not a delivery we can check, so refused.
	const sent = SignedBody.safeParse(JSON.parse(body));
	return sent.success && Math.abs(now - sent.data.webhookTimestamp) <= TOLERANCE_MS;
}

/** Deletes a workspace's stored token and its links. */
async function removeWorkspace(env: Env, access: Access, org: string): Promise<void> {
	await deleteAccountRoutes(access, env.DB, workspace(org));
	await deleteConnection(env.DB, workspace(org));
}

const GITHUB_URL = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/;

/**
 * The repository a Linear issue's work goes to: the link for its team and
 * project, else the link for its whole team. Null when neither is linked.
 */
async function repoFor(env: Env, access: Access, cfg: AgentConfig, org: string, issueId: string): Promise<string | null> {
	const { issue } = parse(
		IssueScope,
		await gql(cfg.appToken, "query($id:String!){issue(id:$id){team{id} project{id}}}", { id: issueId }),
		"Linear issue scope",
	);
	const team = issue.team.id;
	return repoForScope(access, env.DB, workspace(org), issue.project ? [scopeId(team, issue.project.id), scopeId(team)] : [scopeId(team)]);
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

/** The tracking issue of a Linear issue Feanor already worked on: its session, else its attachment. */
async function existingTracking(
	env: Env,
	access: Access,
	cfg: AgentConfig,
	org: string,
	issueId: string,
): Promise<{ repo: string; number: number | null } | null> {
	const known = await originOfRef(access, env.DB, LINEAR, issueId);
	if (known) return { repo: known.repo, number: known.issue };
	const repo = await repoFor(env, access, cfg, org, issueId);
	if (!repo) return null;
	const [number] = await attachedIssues(cfg, issueId, repo);
	return number === undefined ? null : { repo, number };
}

/**
 * A linked Linear issue became Done or Canceled: close its tracking issue as
 * completed or not planned. A tracking issue that is already closed is left alone.
 * `accept` is called once there is one to close, before anything changes.
 */
async function closeFinished(env: Env, access: Access, cfg: AgentConfig, p: LinearWebhook, issue: { id: string; identifier?: string | null | undefined }, done: boolean, accept: () => void): Promise<Response> {
	const found = await existingTracking(env, access, cfg, p.organizationId, issue.id);
	if (!found) return text("ignored: no tracking issue");
	const { token } = await githubAuth(env, access, found.repo);
	const url = `https://api.github.com/repos/${found.repo}/issues/${found.number}`;
	const current = await fetch(url, { headers: ghHeaders(token) });
	if (!current.ok) throw new Error(`get tracking issue: ${current.status}`);
	if (parse(Issue, await current.json(), "GitHub tracking issue").state === "closed") return text("ignored: already closed");
	accept();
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

const nameOf = (actor: Actor | null | undefined): string => actor?.name ?? "a Linear member";

/** Stop: halts the issue's task and its runs, starts no stage, and tells the session. */
async function stopSession(env: Env, access: Access, scope: LogScope, cfg: AgentConfig, s: AgentSession, issue: SessionIssue, actor: Actor | null | undefined, emit: Emit): Promise<Response> {
	let body = "Stopped. Reply or mention Feanor to start again.";
	try {
		const known = await originOfRef(access, env.DB, LINEAR, issue.id);
		if (known) {
			scope = withIds(scope, { repo: known.repo, issue: known.issue });
			await emit({ kind: "stop", origin: { ...known, session: s.id }, via: null, author: nameOf(actor), text: "", attachments: [], item: null }, scope);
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

/** Linear's agent webhook. `access` is the webhook's own (index.ts), used only after the signature checks. */
export async function webhook({ request, env, access, body, ctx }: WebhookCall, emit: Emit): Promise<Response> {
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
	const rows: WebhookRows = {
		received: (level) =>
			void logIn(env, scope, { kind: "webhook.received", level, outcome: "ok", message: `Received a Linear ${event.event ?? "webhook"}${event.action ? ` (${event.action})` : ""}`, data: event }),
		ignored: (reason, level) => void logIn(env, scope, { kind: "webhook.ignored", level, outcome: "skipped", message: `Ignored a Linear webhook: ${reason}`, data: { ...event, reason } }),
	};
	// Uninstalling the app revokes its OAuth grant: drop the token and the links.
	if (p.type === "OAuthApp" && p.action === "revoked") {
		logIn(env, scope, { kind: "webhook.received", level: "info", outcome: "ok", message: "Linear revoked Feanor's access: removed the workspace", data: event });
		await removeWorkspace(env, access, p.organizationId);
		return text("removed");
	}
	const cfg = await agentConfig(env, p.organizationId);
	if (!cfg) {
		rows.ignored("unknown workspace", "warn");
		return text("unknown workspace", 202);
	}
	if (!(await claimDelivery(env, delivery))) {
		rows.ignored("duplicate", "debug");
		return text("duplicate");
	}
	const origin = new URL(request.url).origin;
	return inBackground(env, scope, delivery, () => handleEvent(env, access, scope, cfg, p, origin, rows, emit));
}

/**
 * A claimed delivery's work: closing a finished issue's tracking issue, or an agent session event.
 * It writes the delivery's `webhook.received` row as soon as it knows whether there is work: `info`
 * before the work starts, so the watchdog sees a request whose work dies, or `debug` with the
 * `webhook.ignored` row. Both are `debug`, as the watchdog reads a lone `info` one as unanswered.
 */
async function handleEvent(
	env: Env,
	access: Access,
	scope: LogScope,
	cfg: AgentConfig,
	p: LinearWebhook,
	origin: string,
	rows: WebhookRows,
	emit: Emit,
): Promise<Response> {
	const s = p.agentSession;
	const activity = p.agentActivity;
	const skip = (reason: string): void => {
		rows.received("debug");
		rows.ignored(reason, "debug");
	};

	// Done and Canceled close the tracking issue; every other issue event is ignored.
	const data = p.data;
	if (
		p.type === "Issue" && p.action === "update" && data?.id &&
		["completed", "canceled"].includes(data.state?.type ?? "") && p.updatedFrom && "stateId" in p.updatedFrom
	) {
		let accepted = false;
		const accept = () => {
			if (!accepted) rows.received("info");
			accepted = true;
		};
		try {
			const r = await closeFinished(env, access, cfg, p, { id: data.id, identifier: data.identifier }, data.state?.type === "completed", accept);
			const said = await r.clone().text(); // closeFinished's own words
			if (said.startsWith("ignored: ")) skip(said.slice("ignored: ".length));
			return r;
		} catch (e) {
			accept(); // a lookup can fail before there is an issue to close
			logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't close the tracking issue of a finished Linear issue", data: errorData("close tracking issue", e) });
			return text("close failed", 502);
		}
	}

	if (p.type !== "AgentSessionEvent" || !s?.issue) {
		skip("not an agent session event");
		return text("ignored");
	}
	const issue = s.issue;

	const actor = p.action === "prompted" ? (activity?.user ?? s.creator) : s.creator;
	const actorId = actor?.id ?? activity?.userId ?? s.creatorId;
	if (actor?.guest) {
		skip("guest");
		return text("ignored: guest");
	}
	if (actorId && actorId === (cfg.appUserId ?? p.appUserId)) {
		skip("own");
		return text("ignored: own");
	}
	if (p.action !== "created" && p.action !== "prompted") {
		skip("not created or prompted");
		return text("ignored");
	}
	rows.received("info");

	// Linear's Stop button arrives as a prompted event carrying a stop signal.
	if (p.action === "prompted" && activity?.signal === "stop") return stopSession(env, access, scope, cfg, s, issue, actor, emit);

	// Linear shows an agent as unresponsive after ~10 s: answer first.
	await postActivity(cfg.appToken, s.id, {
		type: "thought",
		body: p.action === "created" ? "Feanor is on it." : "Got your reply.",
	}).catch((e: unknown) => logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: "Couldn't post the first activity to the Linear session", data: errorData("first activity", e) }));

	try {
		// A task stays in the repository it started in, even if its links change later.
		const known = await originOfRef(access, env.DB, LINEAR, issue.id);
		const connected = known !== null && (await routedAccounts(access, env.DB, LINEAR, known.repo)).includes(p.organizationId);
		// Disconnected from this workspace, it can't be answered here, so it isn't picked up from here either.
		const repo = known ? (connected ? known.repo : null) : await repoFor(env, access, cfg, p.organizationId, issue.id);
		if (!repo) {
			rows.ignored("team not linked", "warn");
			await postActivity(cfg.appToken, s.id, {
				type: "response",
				body: known
					? `This issue's team is no longer connected to ${known.repo}, so Feanor can't take this. Answer the task in the console (${origin}/r/${known.repo}/tasks${known.issue ? `/${known.issue}` : ""}), or connect the team again on the repository's Integrations page.`
					: `This issue's team isn't linked to a repository, so Feanor can't work on it. Link it under Add a project in the console (${origin}/add), then mention Feanor again.`,
			}).catch(() => {});
			return text("not linked");
		}
		scope = withIds(scope, { repo });
		await startIssue(env, scope, cfg, issue.id);
		// One installation token for every GitHub call below.
		const auth = await githubAuth(env, access, repo);
		const number = known?.issue ?? (await trackingIssue(cfg, issue, auth));
		scope = withIds(scope, { issue: number });
		const from: Origin & { ref: string } = { integration: LINEAR, repo, issue: number, ref: issue.id, session: s.id, thread: null, account: p.organizationId };
		await saveOrigin(access, env.DB, from);
		// Picked up again after being finished: a closed tracking issue reopens.
		await fetch(`https://api.github.com/repos/${repo}/issues/${number}`, {
			method: "PATCH",
			headers: ghHeaders(auth.token),
			body: JSON.stringify({ state: "open" }),
		}).catch((e: unknown) => logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: "Couldn't reopen the tracking issue", data: errorData("reopen tracking issue", e) }));
		const reply =
			p.action === "prompted" ? (activity?.content?.body ?? activity?.body ?? "") : (s.comment?.body ?? "");
		const description = (issue.description ?? "").slice(0, 50000);
		await emit(
			{
				kind: p.action === "created" ? "requested" : "replied",
				origin: from,
				via: null,
				author: nameOf(actor),
				text: reply.slice(0, 50000),
				attachments: uploadsIn(reply, description),
				item: { label: issue.identifier, url: issue.url, title: issue.title, description, author: s.creator?.name ?? "unknown" },
			},
			scope,
			auth,
		);
		return text("dispatched", 202);
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't start a run for a Linear session", data: errorData("agent session", e) });
		await postActivity(cfg.appToken, s.id, {
			type: "error",
			body: "Feanor could not start the run. Check the relay's logs and try again.",
		}).catch(() => {});
		return text("dispatch failed", 502);
	}
}
