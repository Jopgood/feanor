// Linear: the agent webhook body (`POST /linear-agent`, parsed after the signature
// check), GraphQL results and OAuth token responses. Only the fields the code reads.
import * as z from "zod";

/** The signed timestamp `verifyLinear` checks. */
export const SignedBody = z.looseObject({ webhookTimestamp: z.number() });

const Actor = z.looseObject({
	id: z.string().optional(),
	name: z.string().optional(),
	guest: z.boolean().optional(),
});
export type Actor = z.infer<typeof Actor>;

export const SessionIssue = z.looseObject({
	id: z.string(),
	identifier: z.string(),
	url: z.string(),
	title: z.string(),
	description: z.string().nullish(),
});
export type SessionIssue = z.infer<typeof SessionIssue>;

export const AgentSession = z.looseObject({
	id: z.string(),
	issue: SessionIssue.nullish(),
	comment: z.looseObject({ body: z.string().nullish() }).nullish(),
	creator: Actor.nullish(),
	creatorId: z.string().nullish(),
});
export type AgentSession = z.infer<typeof AgentSession>;

/** Every webhook Linear sends the app: agent sessions, issue updates and OAuth app events. */
export const LinearWebhook = z.looseObject({
	type: z.string().optional(),
	action: z.string().optional(),
	organizationId: z.string(),
	appUserId: z.string().nullish(),
	webhookTimestamp: z.number().optional(),
	agentSession: AgentSession.nullish(),
	agentActivity: z
		.looseObject({
			id: z.string().optional(),
			user: Actor.nullish(),
			userId: z.string().nullish(),
			signal: z.string().nullish(),
			content: z.looseObject({ body: z.string().nullish() }).nullish(),
			body: z.string().nullish(),
		})
		.nullish(),
	data: z
		.looseObject({
			id: z.string().optional(),
			identifier: z.string().nullish(),
			state: z.looseObject({ type: z.string().optional() }).nullish(),
		})
		.nullish(),
	updatedFrom: z.record(z.string(), z.unknown()).nullish(),
});
export type LinearWebhook = z.infer<typeof LinearWebhook>;

/** `POST https://api.linear.app/oauth/token`. */
export const LinearToken = z.looseObject({
	access_token: z.string(),
	refresh_token: z.string().nullish(),
	expires_in: z.number().nullish(),
});
export type LinearToken = z.infer<typeof LinearToken>;

// ---------- GraphQL ----------

/** Every GraphQL response: `data`, or `errors`. */
export const GraphQLResponse = z.looseObject({ data: z.unknown().optional(), errors: z.unknown().optional() });

const Id = z.looseObject({ id: z.string() });

export const OrganizationViewer = z.looseObject({ organization: Id, viewer: Id });

/** `{ organization { id name } }`, read with a user's token (Connect Linear). */
export const Organization = z.looseObject({ organization: Id.extend({ name: z.string().optional() }) });

/** An issue's team and project, to find its link. */
export const IssueScope = z.looseObject({ issue: z.looseObject({ team: Id, project: Id.nullish() }) });

/** The parent of a task's sub-issues. Null when the app token can't see it. */
export const ParentIssue = z.looseObject({
	issue: z
		.looseObject({ id: z.string(), identifier: z.string(), url: z.string(), team: Id, project: Id.nullish() })
		.nullable(),
});
export type ParentIssue = NonNullable<z.infer<typeof ParentIssue>["issue"]>;

/** `issue(id)` for `GET /runner/issue`: the issue now, with its parent and sub-issues for the scope check. */
export const CurrentIssue = z.looseObject({
	issue: z
		.looseObject({
			id: z.string(),
			identifier: z.string(),
			title: z.string(),
			description: z.string().nullish(),
			url: z.string(),
			state: z.looseObject({ name: z.string(), type: z.string().optional() }).nullish(),
			parent: Id.nullish(),
			children: z.looseObject({ nodes: z.array(Id) }),
			comments: z.looseObject({
				nodes: z.array(
					z.looseObject({
						body: z.string(),
						createdAt: z.string(),
						user: z.looseObject({ name: z.string() }).nullish(),
						botActor: z.looseObject({ name: z.string().nullish() }).nullish(),
					}),
				),
			}),
		})
		.nullable(),
});
export type CurrentIssue = z.infer<typeof CurrentIssue>;

export const IssueCreated = z.looseObject({
	issueCreate: z.looseObject({
		issue: z.looseObject({ id: z.string(), identifier: z.string(), url: z.string().optional() }),
	}),
});

export const IssueStates = z.looseObject({
	issue: z.looseObject({
		state: z.looseObject({ type: z.string() }).nullish(),
		team: z.looseObject({
			states: z.looseObject({ nodes: z.array(z.looseObject({ id: z.string(), position: z.number() })) }),
		}),
	}),
});

export const IssueAttachments = z.looseObject({
	issue: z.looseObject({ attachments: z.looseObject({ nodes: z.array(z.looseObject({ url: z.string() })) }) }),
});

export const Teams = z.looseObject({
	teams: z.looseObject({
		nodes: z.array(
			z.looseObject({
				id: z.string(),
				name: z.string(),
				projects: z.looseObject({ nodes: z.array(z.looseObject({ id: z.string(), name: z.string() })) }),
			}),
		),
	}),
});
export type Team = z.infer<typeof Teams>["teams"]["nodes"][number];
