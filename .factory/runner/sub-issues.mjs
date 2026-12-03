// Creates a task's delivery-step sub-issues through the relay, which holds the
// workspace's Linear app token. The runner authenticates with its Actions OIDC token.
import { oidcToken, relayUrl } from "./report.mjs";

/**
 * Asks the relay to create one sub-issue per delivery step under the parent,
 * each blocked by the one before, and returns them in order as
 * `{ step, title, identifier, url }`. Throws on failure.
 */
export async function createStepIssues(parentId, steps, spec, { env = process.env, fetchFn = fetch } = {}) {
	const url = relayUrl(env);
	if (!url) throw new Error("FEANOR_RELAY_URL is not set");
	const token = await oidcToken(url, env, fetchFn);
	const r = await fetchFn(`${url}/runner/sub-issues`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
		body: JSON.stringify({ issue: parentId, spec, steps: steps.map(({ title, description }) => ({ title, description })) }),
	});
	if (!r.ok) throw new Error(`relay /runner/sub-issues: ${r.status} ${(await r.text()).slice(0, 200)}`);
	return r.json();
}
