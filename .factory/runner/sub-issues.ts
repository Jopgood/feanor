// Creates a task's delivery-step sub-issues through the relay, which holds the
// origin's token. The runner authenticates with its Actions OIDC token.
import { oidcToken, relayUrl } from "./report.ts";
import { parse } from "./schemas/parse.ts";
import { SubIssuesResponse, type SubIssue } from "./schemas/relay.ts";
import type { TaskOrigin } from "./schemas/state.ts";
import type { RelayOptions } from "./types/io.ts";
import type { StepInput } from "./types/task.ts";

/**
 * Asks the relay to create one sub-issue per delivery step under the origin's item,
 * each blocked by the one before, and returns them in order as
 * `{ step, title, identifier, url }`. Throws on failure.
 */
export async function createStepIssues(
	origin: TaskOrigin,
	steps: StepInput[],
	spec: unknown,
	{ env = process.env, fetchFn = fetch }: RelayOptions = {},
): Promise<SubIssue[]> {
	const url = relayUrl(env);
	if (!url) throw new Error("FEANOR_RELAY_URL is not set");
	const token = await oidcToken(url, env, fetchFn);
	const r = await fetchFn(`${url}/runner/sub-issues`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
		body: JSON.stringify({ integration: origin.integration, issue: origin.ref, spec, steps: steps.map(({ title, description }) => ({ title, description })) }),
	});
	if (!r.ok) throw new Error(`relay /runner/sub-issues: ${r.status} ${(await r.text()).slice(0, 200)}`);
	return parse(SubIssuesResponse, await r.json(), "relay /runner/sub-issues response");
}
