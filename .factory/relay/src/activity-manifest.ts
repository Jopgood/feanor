// `GET /api/activity/schema`: the data-table-filters table manifest (v0.0.1) for `/api/activity`.
// It says what the list endpoint computes, so the data-table-filters conformance check can hold it
// to that: `pnpm --filter @dtf/registry conformance <relay>/api/activity/schema` in a clone of
// openstatusHQ/data-table-filters. The console's own schema (step 3) describes the same columns.
import { CHECKBOX_COLUMNS, DEFAULT_SIZE, FLAG_COLUMN, SLIDER_COLUMN } from "./activity-query.ts";
import { FLAGS, KINDS, LEVELS, OUTCOMES, SOURCES } from "./types/activity.ts";

type Filter = { type: "input" | "checkbox" | "slider" | "timerange"; options?: { label: string; value: string }[]; unit?: string };

const options = (values: readonly string[]) => values.map((value) => ({ label: value, value }));

function column(key: string, kind: string, label: string, display: string, filter: Filter | null, extra: Record<string, unknown> = {}) {
	return {
		key,
		kind,
		label,
		optional: !["id", "at", "level", "source", "kind", "outcome", "message"].includes(key),
		display: { type: display },
		hidden: false,
		enableHiding: true,
		hideHeader: false,
		resizable: false,
		sortable: key === "at",
		filter: filter && { defaultOpen: false, commandDisabled: false, ...filter },
		sheet: {},
		provenance: { source: "manual" },
		...extra,
	};
}

export const ACTIVITY_MANIFEST = {
	version: "0.0.1",
	schema: {
		version: 1,
		columns: [
			column("id", "string", "ID", "code", null, { hidden: true }),
			column("at", "timestamp", "Time", "timestamp", { type: "timerange" }),
			column("level", "enum", "Level", "level-indicator", { type: "checkbox", options: options(LEVELS) }, { enumValues: [...LEVELS] }),
			column("source", "enum", "Source", "badge", { type: "checkbox", options: options(SOURCES) }, { enumValues: [...SOURCES] }),
			column("kind", "enum", "Kind", "code", { type: "checkbox", options: options(KINDS) }, { enumValues: [...KINDS] }),
			column("outcome", "enum", "Outcome", "badge", { type: "checkbox", options: options(OUTCOMES) }, { enumValues: [...OUTCOMES] }),
			column("integration", "string", "Integration", "text", { type: "checkbox" }),
			column("repo", "string", "Repository", "text", { type: "checkbox" }),
			column("issue", "number", "Issue", "number", { type: "input" }),
			column("external_ref", "string", "External ID", "code", { type: "input" }),
			column("stage", "string", "Stage", "text", { type: "checkbox" }),
			column("run_id", "string", "Run", "code", { type: "input" }),
			column(SLIDER_COLUMN, "number", "Duration", "number", { type: "slider", unit: "ms" }),
			column(FLAG_COLUMN, "enum", "Watchdog flag", "badge", { type: "checkbox", options: options(FLAGS) }, { enumValues: [...FLAGS] }),
			column("message", "string", "Message", "text", null),
		],
	},
	primaryKey: "id",
	rowLabel: "{kind} · {message}",
	capabilities: {
		facets: true,
		facetedColumns: [...CHECKBOX_COLUMNS, FLAG_COLUMN, SLIDER_COLUMN],
		totalRowCount: true,
		filterRowCount: true,
		chart: true,
		backwardPagination: true,
		actions: false,
	},
	chart: { columnKey: "at", series: LEVELS.map((key) => ({ key })) },
	defaults: { sort: { id: "at", desc: true }, size: DEFAULT_SIZE },
} as const;
