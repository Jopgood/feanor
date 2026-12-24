// The activity view's table (specs/observability.md, Console): one `createTableSchema` definition
// that the columns, the filters and the row sheet are generated from, over `GET /api/activity`.
// The columns are Time, Level, Source, Task, Kind, Message and Duration; the other filters (outcome,
// repository, stage, integration and the IDs) are hidden columns, so they filter and show in the
// sheet. Checkbox options come from the endpoint's facets, so the kinds aren't listed twice.
import { addressFields } from "@/lib/activity-query";
import { field } from "@/lib/store/schema";
import { col, createTableSchema, generateFilterSchema, type InferTableType } from "@/lib/table-schema";

export const LEVELS = ["error", "warn", "info", "debug"] as const;

/**
 * A checkbox column whose options are the endpoint's facets: the values that occur, with counts.
 * No list here, so its filter field is a plain string list (in filterSchema below), not literals.
 */
const facet = () => col.enum<readonly string[]>([]);

export const tableSchema = createTableSchema({
	level: col.presets.logLevel(LEVELS).display("level-indicator").hideHeader().size(37).sheet(),
	at: col.presets
		.timestamp()
		.label("Time")
		// `/api/activity` sorts by time, newest first, and nothing else.
		.sortable(false)
		.defaultOpen()
		.commandDisabled()
		// The one unsized column: it absorbs the table's leftover width.
		.minSize(180)
		.sheet(),
	source: facet().label("Source").display("badge").size(90).sheet(),
	issue: col.number().label("Task").filterable("input").size(150).sheet({ label: "Issue" }),
	kind: facet().label("Kind").display("code").size(150).sheet(),
	message: col.string().label("Message").notFilterable().size(240).sheet(),
	duration_ms: col.presets.duration("ms").label("Duration").size(90).sheet(),
	outcome: facet().label("Outcome").display("badge").hidden().sheet(),
	repo: facet().label("Repository").hidden().sheet(),
	stage: facet().label("Stage").hidden().sheet(),
	// A watchdog flag's state, which the relay works out for each listed row: the health badge links to `flag=open`.
	flag: col.enum(["open", "cleared"]).label("Watchdog flag").display("badge").filterable("checkbox").hidden().sheet(),
	integration: facet().label("Integration").hidden().sheet(),
	external_ref: col.string().label("External ID").display("code").filterable("input").hidden().sheet(),
	run_id: col.string().label("Run").display("code").filterable("input").hidden().sheet(),
	external_session: col.string().label("Session").display("code").sheetOnly().sheet(),
	account: col.string().label("Account").display("code").sheetOnly().sheet(),
	delivery_id: col.string().label("Delivery").display("code").sheetOnly().sheet(),
	cost_usd: col.number().label("Cost").display("number", { unit: "$" }).sheetOnly().sheet(),
	id: col.string().label("ID").display("code").sheetOnly().sheet(),
});

/** Where a row links, from the relay (`ActivityLinks` in the relay's types/activity.ts). */
export interface ActivityLinks {
	task: { label: string; url: string | null } | null;
	issue: string | null;
	run: string | null;
	/** The ID of a finished stage's trace, for the console's trace page. */
	trace: string | null;
}

/** A row as the table holds it: `at` revived to a Date, the IDs nullable. */
export type ActivityRow = InferTableType<typeof tableSchema.definition> & { links?: ActivityLinks };

/**
 * The filter state: the generated filters, with the faceted columns as string lists, and the
 * view's own state: sort, the open row (`uuid`), Live, and the page cursor.
 */
export const filterSchema = generateFilterSchema(tableSchema.definition, {
	source: field.array(field.string()),
	kind: field.array(field.string()),
	outcome: field.array(field.string()),
	repo: field.array(field.string()),
	stage: field.array(field.string()),
	integration: field.array(field.string()),
	sort: field.sort(),
	uuid: field.string(),
	live: field.boolean().default(false),
	cursor: field.timestamp(),
	direction: field.stringLiteral(["prev", "next"] as const),
});

export type FilterState = typeof filterSchema._type;

/** Keys that aren't column filters. */
export const STATE_KEYS = new Set(["sort", "uuid", "live", "cursor", "direction"]);

/** The fields nuqs keeps in the address: every filter, sort, the open row and `live`, not the page cursor. */
export const addressSchema = addressFields(filterSchema.definition);

/** What is the same for every row of one task, so its timeline doesn't filter by it. */
export const TASK_KEYS: ReadonlySet<string> = new Set(["repo", "issue", "integration", "external_ref"]);

/** The filters a task's timeline has, and keeps in the address: no task, order or Live, which the timeline sets itself. */
export const timelineSchema = Object.fromEntries(Object.entries(addressSchema).filter(([key]) => !TASK_KEYS.has(key) && key !== "sort" && key !== "live"));

/** A watchdog flag in a task's timeline: a stronger tint than an error's, and a bar down its left edge. */
export const FLAG_ROW =
	"bg-error/15 hover:bg-error/20 data-[state=selected]:bg-error/25 dark:bg-error/25 dark:hover:bg-error/30 dark:data-[state=selected]:bg-error/35 font-medium [&>td:first-child]:shadow-[inset_3px_0_0_var(--error)]";

/** The rows a level's row is tinted with, as in the data-table-filters example. */
export function levelRowClassName(level: string): string {
	if (level === "warn")
		return "bg-warning/5 hover:bg-warning/10 data-[state=selected]:bg-warning/20 dark:bg-warning/10 dark:hover:bg-warning/20 dark:data-[state=selected]:bg-warning/30";
	if (level === "error")
		return "bg-error/5 hover:bg-error/10 data-[state=selected]:bg-error/20 dark:bg-error/10 dark:hover:bg-error/20 dark:data-[state=selected]:bg-error/30";
	return "";
}
