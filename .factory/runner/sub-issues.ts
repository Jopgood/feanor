// Creates a task's delivery steps through the relay: a tracking issue each, and their mirrors in the
// task's origin where it can hold them. The runner authenticates with its Actions OIDC token.
import { refused, relayUrl, sendRelay } from "./report.ts";
import { parse } from "./schemas/parse.ts";
import { StepsCreatedResponse, SubIssuesResponse } from "./schemas/relay.ts";
import type { TaskState } from "./schemas/state.ts";
import type { RelayOptions } from "./types/io.ts";
import type { StepInput, StepIssues } from "./types/task.ts";

/**
 * Asks the relay to create one task per delivery step, in order. Asking again makes only what is
 * missing. A relay from before `POST /runner/steps` answers 405, and then only makes the sub-issues
 * in an origin that can hold them. Throws on failure.
 */
export async function createStepIssues({ issue, origin }: Pick<TaskState, "issue" | "origin">, input: StepInput[], spec: unknown, options: RelayOptions = {}): Promise<StepIssues> {
	if (!relayUrl(options.env ?? process.env)) throw new Error("FEANOR_RELAY_URL is not set");
	const steps = input.map(({ title, description }) => ({ title, description }));
	const send = (route: string, body: object) => sendRelay("POST", route, "application/json", JSON.stringify({ ...body, spec, steps }), options);
	const r = await send("steps", { issue });
	if (r.status === 405 && origin?.ref && origin.can?.steps) {
		const old = await send("sub-issues", { integration: origin.integration, issue: origin.ref });
		if (!old.ok) throw await refused("sub-issues", old);
		return { sub_issues: parse(SubIssuesResponse, await old.json(), "relay /runner/sub-issues response") };
	}
	if (!r.ok) throw await refused("steps", r);
	const made = parse(StepsCreatedResponse, await r.json(), "relay /runner/steps response");
	return { sub_issues: made.steps, steps_url: made.console, ...(made.mirror_error !== undefined && { mirror_error: made.mirror_error }) };
}
