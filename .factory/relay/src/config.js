// The only place the relay reads credentials. `single` mode (the default) reads
// env vars exactly as before. `hosted` mode will read D1 and mint GitHub App
// installation tokens (steps 2 and 3 of specs/feanor-app.md).

export const AGENT_NAMES = ["feanor", "factory"];

export const mode = (env) => (env.FEANOR_MODE === "hosted" ? "hosted" : "single");

/** Linear agent config for a workspace. */
export async function agentConfig(env, _workspace) {
	if (mode(env) === "hosted") throw new Error("hosted mode is not implemented yet");
	return {
		name: env.AGENT_NAME || AGENT_NAMES[0],
		names: AGENT_NAMES,
		appUserId: env.LINEAR_APP_USER_ID || undefined,
		appToken: env.LINEAR_APP_TOKEN || undefined,
		webhookSecret: env.LINEAR_AGENT_WEBHOOK_SECRET || env.LINEAR_WEBHOOK_SECRET,
	};
}

/** The repo to dispatch to and a token for it. */
export async function githubAuth(env, repo = env.GITHUB_REPO) {
	if (mode(env) === "hosted") throw new Error("hosted mode is not implemented yet");
	return { repo, token: env.GITHUB_TOKEN };
}
