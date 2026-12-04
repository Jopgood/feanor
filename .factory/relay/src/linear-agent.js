// Feanor as a Linear agent (hosted mode): the "Add to Linear" install and the
// `POST /linear-agent` webhook for agent sessions.
//
// Payload shapes follow Linear's agent docs and are not yet verified against a
// live workspace: agentSession.{id,issue,comment,creator}, agentActivity,
// organizationId, appUserId, and the `Linear-Delivery` header.
import { isMention } from "../../runner/mention.mjs";
import { activityFor } from "../../runner/activity.mjs";
import { agentConfig, exchangeCode, githubAuth, saveWorkspace } from "./config.js";
import { firstDelivery } from "./deliveries.js";
import { sendDispatch } from "./dispatch.js";
import { verifyLinear } from "./index.js";
import { cancelRunsWith } from "./api.js";
import { readSession, sessionCookie } from "./setup.js";

const SCOPES = "read,write,app:assignable,app:mentionable";
const text = (s, status = 200) => new Response(s, { status });

export async function gql(token, query, variables = {}) {
	const r = await fetch("https://api.linear.app/graphql", {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
		body: JSON.stringify({ query, variables }),
	});
	const json = await r.json();
	if (!r.ok || json.errors) throw new Error(JSON.stringify(json.errors ?? r.status));
	return json.data;
}

/** Posts an agent activity: `{type: thought|elicitation|response|error, body}`. */
export const postActivity = (token, sessionId, { type, body }) =>
	gql(
		token,
		"mutation($i:AgentActivityCreateInput!){agentActivityCreate(input:$i){success}}",
		{ i: { agentSessionId: sessionId, content: { type, body } } },
	);

/** Maps a stage result to an activity and posts it. */
export const postStageActivity = (token, sessionId, stage) =>
	postActivity(token, sessionId, activityFor(stage));

// ---------- install ----------

export async function handleInstall(request, env) {
	const url = new URL(request.url);
	const redirect = `${url.origin}/install/linear/callback`;
	if (url.pathname === "/install/linear") {
		const state = crypto.randomUUID();
		const q = new URLSearchParams({
			client_id: env.LINEAR_CLIENT_ID,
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
		const { organization, viewer } = await gql(
			t.access_token,
			"{ organization { id name } viewer { id } }",
		);
		await saveWorkspace(env, organization.id, viewer.id, t);
		const prior = readSession(env, request) ?? {};
		return new Response(null, {
			status: 302,
			headers: { Location: "/setup", "Set-Cookie": sessionCookie(env, { org: organization.id, inst: prior.inst ?? [] }) },
		});
	}
	return text("not found", 404);
}

/** Deletes a workspace's stored token and its links. */
export async function removeWorkspace(env, org) {
	await env.DB.prepare("DELETE FROM links WHERE linear_org_id = ?").bind(org).run();
	await env.DB.prepare("DELETE FROM workspaces WHERE linear_org_id = ?").bind(org).run();
}

// ---------- webhook ----------

const GITHUB_URL = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/;

/**
 * The repository a Linear issue's work goes to: the link for its team and
 * project, else the link for its whole team. Null when neither is linked.
 */
export async function repoFor(env, cfg, org, issueId) {
	const { issue } = await gql(cfg.appToken, "query($id:String!){issue(id:$id){team{id} project{id}}}", { id: issueId });
	const row = await env.DB.prepare(
		`SELECT repo FROM links WHERE linear_org_id = ? AND linear_team_id = ? AND linear_project_id IN (?, '')
		 ORDER BY linear_project_id DESC LIMIT 1`,
	).bind(org, issue.team.id, issue.project?.id ?? "").first();
	return row?.repo ?? null;
}

/**
 * Moves an issue still in Backlog or Unstarted to its team's first started
 * state (lowest position), so the board shows Feanor is on it. Started,
 * completed and canceled issues are left where they are: never backwards.
 * Failures are logged and never stop the run.
 */
async function startIssue(cfg, issueId) {
	try {
		const { issue } = await gql(
			cfg.appToken,
			'query($id:String!){issue(id:$id){state{type} team{states(filter:{type:{eq:"started"}}){nodes{id position}}}}}',
			{ id: issueId },
		);
		if (!["backlog", "unstarted"].includes(issue.state?.type)) return;
		const [first] = [...issue.team.states.nodes].sort((a, b) => a.position - b.position);
		if (!first) return;
		await gql(cfg.appToken, "mutation($id:String!,$s:String!){issueUpdate(id:$id,input:{stateId:$s}){success}}", {
			id: issueId,
			s: first.id,
		});
	} catch (e) {
		console.log(`start issue ${issueId}: ${e.message}`);
	}
}

/** The tracking issue for a Linear issue in `repo`: from its attachments, else a new one. */
async function trackingIssue(env, cfg, issue, repo) {
	const { token } = await githubAuth(env, repo);
	const { issue: l } = await gql(cfg.appToken, "query($id:String!){issue(id:$id){attachments{nodes{url}}}}", { id: issue.id });
	for (const a of l.attachments.nodes) {
		const m = GITHUB_URL.exec(a.url);
		if (m && m[1].toLowerCase() === repo.toLowerCase()) return Number(m[2]);
	}
	const r = await fetch(`https://api.github.com/repos/${repo}/issues`, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" },
		body: JSON.stringify({
			title: `${issue.identifier} ${issue.title}`,
			body: `Tracking issue for Linear [${issue.identifier}](${issue.url}), opened by Feanor.\n\n${issue.description ?? ""}`,
		}),
	});
	if (!r.ok) throw new Error(`create tracking issue: ${r.status}`);
	const created = await r.json();
	await gql(cfg.appToken, "mutation($i:AttachmentCreateInput!){attachmentCreate(input:$i){success}}", {
		i: { issueId: issue.id, url: created.html_url, title: `GitHub #${created.number}` },
	});
	return created.number;
}

// Repository names are stored lowercase, as the runner routes look them up.
async function remember(env, issue, repo, number, session) {
	await env.DB.prepare(
		`INSERT INTO sessions (linear_issue_id, repo, tracking_issue, agent_session_id) VALUES (?1,?2,?3,?4)
		 ON CONFLICT(linear_issue_id) DO UPDATE SET tracking_issue = ?3, agent_session_id = ?4`,
	).bind(issue, repo.toLowerCase(), number, session).run();
}

const ghHeaders = (token) => ({
	Authorization: `Bearer ${token}`,
	Accept: "application/vnd.github+json",
	"User-Agent": "feanor-relay",
});

/** The tracking issue of a Linear issue Feanor already worked on: its session, else its attachment. */
async function existingTracking(env, cfg, org, issueId) {
	const known = await env.DB.prepare("SELECT repo, tracking_issue FROM sessions WHERE linear_issue_id = ?")
		.bind(issueId).first();
	if (known) return { repo: known.repo, number: known.tracking_issue };
	const repo = await repoFor(env, cfg, org, issueId);
	if (!repo) return null;
	const { issue } = await gql(cfg.appToken, "query($id:String!){issue(id:$id){attachments{nodes{url}}}}", { id: issueId });
	for (const a of issue.attachments.nodes) {
		const m = GITHUB_URL.exec(a.url);
		if (m && m[1].toLowerCase() === repo.toLowerCase()) return { repo, number: Number(m[2]) };
	}
	return null;
}

/**
 * A linked Linear issue became Done or Canceled: close its tracking issue as
 * completed or not planned. A tracking issue that is already closed is left alone.
 */
async function closeFinished(env, cfg, p) {
	const issue = p.data;
	const done = issue.state.type === "completed";
	const found = await existingTracking(env, cfg, p.organizationId, issue.id);
	if (!found) return text("ignored: no tracking issue");
	const { token } = await githubAuth(env, found.repo);
	const url = `https://api.github.com/repos/${found.repo}/issues/${found.number}`;
	const current = await fetch(url, { headers: ghHeaders(token) });
	if (!current.ok) throw new Error(`get tracking issue: ${current.status}`);
	if ((await current.json()).state === "closed") return text("ignored: already closed");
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
async function stopSession(env, cfg, s, actor) {
	let body = "Stopped. Reply or mention Feanor to start again.";
	try {
		const known = await env.DB.prepare("SELECT repo, tracking_issue FROM sessions WHERE linear_issue_id = ?")
			.bind(s.issue.id).first();
		if (known) {
			// console-stop marks the task stopped; cancelling the runs halts spend now.
			const r = await sendDispatch(env, "console-stop", {
				issue: known.tracking_issue,
				actor: actor?.name ?? "a Linear member",
			}, known.repo);
			if (!r.ok) throw new Error(`dispatch ${r.status}`);
			const { token } = await githubAuth(env, known.repo);
			await cancelRunsWith(token, known.repo, known.tracking_issue);
		}
	} catch (e) {
		console.log(`stop session ${s.id}: ${e.message}`);
		body = "Feanor could not confirm the stop. Check the relay's logs, or stop the run in the console.";
	}
	await postActivity(cfg.appToken, s.id, { type: "response", body }).catch(() => {});
	return text("stopped");
}

export async function handleAgent(request, env, body) {
	const secret = env.LINEAR_AGENT_WEBHOOK_SECRET;
	if (!verifyLinear(secret, request.headers.get("linear-signature"), body))
		return text("bad signature", 401);
	const p = JSON.parse(body);
	// Uninstalling the app revokes its OAuth grant: drop the token and the links.
	if (p.type === "OAuthApp" && p.action === "revoked") {
		await removeWorkspace(env, p.organizationId);
		return text("removed");
	}
	const s = p.agentSession;
	const activity = p.agentActivity;
	const delivery =
		request.headers.get("linear-delivery") ??
		`${p.type}:${p.action}:${s?.id ?? p.data?.id}:${activity?.id ?? p.webhookTimestamp}`;
	const cfg = await agentConfig(env, p.organizationId);
	if (!cfg) return text("unknown workspace", 202);
	if (!(await firstDelivery(env, delivery))) return text("duplicate");

	// Done and Canceled close the tracking issue; every other issue event is ignored.
	if (
		p.type === "Issue" && p.action === "update" && p.data?.id &&
		["completed", "canceled"].includes(p.data.state?.type) && p.updatedFrom && "stateId" in p.updatedFrom
	) {
		try {
			return await closeFinished(env, cfg, p);
		} catch (e) {
			console.log(`close tracking issue for ${p.data.id}: ${e.message}`);
			await env.DB.prepare("DELETE FROM events WHERE delivery_id = ?").bind(delivery).run().catch(() => {});
			return text("close failed", 502);
		}
	}

	if (p.type !== "AgentSessionEvent" || !s?.issue) return text("ignored");

	const actor = p.action === "prompted" ? (activity?.user ?? s.creator) : s.creator;
	const actorId = actor?.id ?? activity?.userId ?? s.creatorId;
	if (actor?.guest) return text("ignored: guest");
	if (actorId && actorId === (cfg.appUserId ?? p.appUserId)) return text("ignored: own");
	if (p.action !== "created" && p.action !== "prompted") return text("ignored");

	// Linear's Stop button arrives as a prompted event carrying a stop signal.
	if (p.action === "prompted" && activity?.signal === "stop") return stopSession(env, cfg, s, actor);

	// Linear shows an agent as unresponsive after ~10 s: answer first.
	await postActivity(cfg.appToken, s.id, {
		type: "thought",
		body: p.action === "created" ? "Feanor is on it." : "Got your reply.",
	}).catch((e) => console.log(`first activity: ${e.message}`));

	try {
		// A task stays in the repository it started in, even if its links change later.
		const known = await env.DB.prepare("SELECT repo, tracking_issue FROM sessions WHERE linear_issue_id = ?")
			.bind(s.issue.id).first();
		const repo = known?.repo ?? (await repoFor(env, cfg, p.organizationId, s.issue.id));
		if (!repo) {
			await postActivity(cfg.appToken, s.id, {
				type: "response",
				body: `This issue's team isn't linked to a repository, so Feanor can't work on it. Link it on ${new URL(request.url).origin}/setup, then mention Feanor again.`,
			}).catch(() => {});
			return text("not linked");
		}
		await startIssue(cfg, s.issue.id);
		const number = known?.tracking_issue ?? (await trackingIssue(env, cfg, s.issue, repo));
		await remember(env, s.issue.id, repo, number, s.id);
		// Picked up again after being finished: a closed tracking issue reopens.
		await githubAuth(env, repo).then(({ token }) =>
			fetch(`https://api.github.com/repos/${repo}/issues/${number}`, {
				method: "PATCH",
				headers: ghHeaders(token),
				body: JSON.stringify({ state: "open" }),
			})).catch((e) => console.log(`reopen tracking issue: ${e.message}`));
		const reply =
			p.action === "prompted" ? (activity?.content?.body ?? activity?.body ?? "") : (s.comment?.body ?? "");
		const r = await sendDispatch(env, "linear-agent", {
			issue: number,
			session: s.id,
			action: p.action,
			author: actor?.name ?? "a Linear member",
			reply: reply.slice(0, 50000),
			linear: {
				id: s.issue.id,
				identifier: s.issue.identifier,
				url: s.issue.url,
				title: s.issue.title,
				description: (s.issue.description ?? "").slice(0, 50000),
				creator: s.creator?.name ?? "unknown",
			},
		}, repo);
		if (r.ok) return text("dispatched", 202);
		throw new Error(`dispatch ${r.status}`);
	} catch (e) {
		console.log(`agent session ${s.id}: ${e.message}`);
		// Let Linear's retry of this delivery through.
		await env.DB.prepare("DELETE FROM events WHERE delivery_id = ?").bind(delivery).run().catch(() => {});
		await postActivity(cfg.appToken, s.id, {
			type: "error",
			body: "Feanor could not start the run. Check the relay's logs and try again.",
		}).catch(() => {});
		return text("dispatch failed", 502);
	}
}
