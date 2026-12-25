// Calls to Linear's GraphQL API.
import { parse } from "../../../../runner/schemas/parse.ts";
import type { Activity } from "../../../../runner/types/task.ts";
import { GraphQLResponse } from "../../schemas/linear.ts";
import type { TrackingIssue } from "../../types/integration.ts";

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

/** Attaches a tracking issue on GitHub to a Linear issue. */
export const attachIssue = (token: string, issueId: string, { number, url }: TrackingIssue): Promise<unknown> =>
	gql(token, "mutation($i:AttachmentCreateInput!){attachmentCreate(input:$i){success}}", { i: { issueId, url, title: `GitHub #${number}` } });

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
