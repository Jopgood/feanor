// `GET /api/activity` and `/api/activity/schema` (specs/observability.md, Reading), after api.ts has
// checked the console session. Core code: it imports no Linear or GitHub module (integrations.test.ts).
import { ACTIVITY_MANIFEST } from "./activity-manifest.ts";
import { parseBody } from "./body.ts";
import { activityPage } from "./data/activity.ts";
import { tracesOfRows } from "./data/traces.ts";
import { integrations } from "./integrations/index.ts";
import { ActivityQuery } from "./schemas/activity.ts";
import type { Access } from "./types/access.ts";
import type { ActivityLinks, ActivityView, LinkedActivityView } from "./types/activity.ts";
import type { Env } from "./types/env.ts";
import type { Integration } from "./types/integration.ts";

const json = (data: unknown) => Response.json(data, { headers: { "Cache-Control": "no-store" } });

/**
 * A row's links: the task in its integration, through that integration's `describe` (none when the
 * integration isn't set up on this relay), the repository's tracking issue and Actions run, and `trace`.
 */
export function rowLinks(row: ActivityView, registry: ReadonlyMap<string, Integration>, trace: string | null = null): ActivityLinks {
	const integration = row.integration ? registry.get(row.integration) : undefined;
	return {
		task: integration?.describe(row) ?? null,
		issue: row.repo && row.issue ? `https://github.com/${row.repo}/issues/${row.issue}` : null,
		run: row.repo && row.run_id ? `https://github.com/${row.repo}/actions/runs/${encodeURIComponent(row.run_id)}` : null,
		trace,
	};
}

/** The response for `/api/activity[/schema]`, or null for any other path, with the rows `access` sees. */
export async function activityApi(env: Env, access: Access, parts: string[], searchParams: URLSearchParams): Promise<Response | null> {
	if (parts[0] !== "activity") return null;
	if (parts.length === 2 && parts[1] === "schema") return json(ACTIVITY_MANIFEST);
	if (parts.length !== 1) return null;
	// An empty parameter is an unset filter, as the table's serializer leaves it out.
	const q = parseBody(ActivityQuery, Object.fromEntries([...searchParams].filter(([, v]) => v !== "")), "activity query");
	// Limited to the rows this session sees, before any filter (behavior 7).
	const page = await activityPage(access, env.DB, q);
	const registry = integrations(env);
	const stages = page.data.flatMap(({ id, kind, repo, run_id, stage, at }) => (kind === "stage.finished" && repo && run_id && stage ? [{ id, repo, run_id, stage, at: Date.parse(at) }] : []));
	const traces = await tracesOfRows(access, env.DB, stages);
	const data: LinkedActivityView[] = page.data.map((row) => ({ ...row, links: rowLinks(row, registry, traces.get(row.id)) }));
	return json({ ...page, data });
}
