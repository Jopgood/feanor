// `GET /api/activity` and `/api/activity/schema` (specs/observability.md, Reading), after api.ts has
// checked the console session. Core code: it imports no Linear or GitHub module (integrations.test.ts).
import { ACTIVITY_MANIFEST } from "./activity-manifest.ts";
import { activityPage } from "./activity-query.ts";
import { parseBody } from "./body.ts";
import { ActivityQuery } from "./schemas/activity.ts";
import type { Env } from "./types/env.ts";

const json = (data: unknown) => Response.json(data, { headers: { "Cache-Control": "no-store" } });

/** The response for `/api/activity[/schema]`, or null for any other path. `repos` is what the session sees. */
export async function activityApi(env: Env, parts: string[], searchParams: URLSearchParams, repos: () => Promise<string[]>): Promise<Response | null> {
	if (parts[0] !== "activity") return null;
	if (parts.length === 2 && parts[1] === "schema") return json(ACTIVITY_MANIFEST);
	if (parts.length !== 1) return null;
	// An empty parameter is an unset filter, as the table's serializer leaves it out.
	const q = parseBody(ActivityQuery, Object.fromEntries([...searchParams].filter(([, v]) => v !== "")), "activity query");
	// Limited to the repositories this session sees, before any filter (behavior 7).
	return json(await activityPage(env.DB, q, await repos()));
}
