// Linear as the origin a task's messages go to: comments on the issue, and activities in its agent session.
import type { Activity } from "../../../../runner/types/task.ts";
import { StatusError } from "../../errors.ts";
import { errorData, logIn } from "../../log.ts";
import type { CallContext, Origin, OutboundMessage } from "../../types/integration.ts";
import { gql, postActivity } from "./client.ts";
import { agentConfig, workspaceFor } from "./config.ts";

const TYPES = { question: "elicitation", progress: "thought", result: "response", error: "error", answer: "thought" } as const satisfies Record<string, Activity["type"]>;

export async function post({ env, access, scope }: CallContext, origin: Origin, message: OutboundMessage): Promise<void> {
	const cfg = await agentConfig(env, await workspaceFor(env, access, origin));
	if (!cfg?.appToken) throw new StatusError(404, "repository is not linked to a Linear workspace");
	const session = origin.session;
	if (message.kind === "comment" || (message.kind === "answer" && !session)) {
		const thread = message.kind === "comment" ? message.thread : origin.thread;
		await gql(cfg.appToken, "mutation($i:CommentCreateInput!){commentCreate(input:$i){success}}", {
			i: { issueId: origin.ref, body: message.text.slice(0, 60000), ...(thread && { parentId: thread }) },
		});
		return;
	}
	if (!session) throw new StatusError(404, "no agent session");
	const act: Activity = { type: TYPES[message.kind], body: message.text.slice(0, 9500) };
	const options = message.kind === "question" ? (message.options ?? []) : [];
	// The question matters more than its choices: if Linear rejects the
	// select signal, it is logged and the question is posted without it.
	await (options.length
		? postActivity(cfg.appToken, session, { ...act, options }).catch((e: unknown) => {
				logIn(env, scope, { kind: "error", level: "warn", outcome: "failed", message: "Linear refused a question's choices; posted it without them", data: errorData("runner activity options", e) });
				return postActivity(cfg.appToken, session, act);
			})
		: postActivity(cfg.appToken, session, act));
}
