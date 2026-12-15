// Reads one Actions run with the repository's installation token: the watchdog's "run never ended"
// rule records its conclusion. Passed to the watchdog by the scheduled handler (index.ts), so the
// watchdog itself imports no GitHub module.
import { parse } from "../../runner/schemas/parse.ts";
import { installationToken } from "./config.ts";
import { WorkflowRun } from "./schemas/github.ts";
import type { Access } from "./types/access.ts";
import type { Env } from "./types/env.ts";

/** The run's conclusion, or its status while it has none. Throws when it can't be read. */
export async function runConclusion(env: Env, access: Access, repo: string, runId: string): Promise<string> {
	const token = await installationToken(env, access, repo);
	const r = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${encodeURIComponent(runId)}`, {
		headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "feanor-relay" },
	});
	if (!r.ok) throw new Error(`actions run ${runId}: ${r.status}`);
	const run = parse(WorkflowRun, await r.json(), "GitHub Actions run");
	return run.conclusion ?? run.status ?? "unknown";
}
