// The console's preferences as stored under `feanor:preferences` (specs/console-state.md, behavior 17).
// Each field has its own schema so `merge` can check them one at a time: a field that fails goes back
// to its default and the rest keep their stored values (behavior 19).
import { z } from "zod";
import type { RefreshChoice as Choice } from "@/lib/activity-refresh";

/** Live, Off, or one of the Refresh every intervals (`REFRESH_EVERY`; a test keeps the two in step). */
export const RefreshChoice = z.enum(["live", "off", "10s", "30s", "1m", "5m"]) satisfies z.ZodType<Choice>;
export type RefreshChoice = z.infer<typeof RefreshChoice>;

/** The filter command's recent searches, newest first. */
export const Searches = z.array(z.looseObject({ search: z.string(), timestamp: z.number() }));

/** What one table keeps, each field checked on its own. */
export const TableFields = {
	/** Column order, by column ID. */
	order: z.array(z.string()),
	/** Column visibility, by column ID. */
	visibility: z.record(z.string(), z.boolean()),
	/** Whether the filter panel is open. */
	controls: z.boolean(),
	searches: Searches,
};
export type TableField = keyof typeof TableFields;

export const TablePreferences = z.looseObject({
	order: TableFields.order.optional(),
	visibility: TableFields.visibility.optional(),
	controls: TableFields.controls.optional(),
	searches: TableFields.searches.optional(),
});
export type TablePreferences = z.infer<typeof TablePreferences>;

/** Secret marks ("Mark done" for the Claude secret), by lower-cased `owner/name`. */
export const SecretDone = z.record(z.string(), z.literal(true));

/** The stored object at version 1. */
export const Preferences = z.looseObject({
	tables: z.record(z.string(), TablePreferences),
	refresh: RefreshChoice,
	secretDone: SecretDone,
});
export type Preferences = z.infer<typeof Preferences>;

/** The stored JSON: `persist` wraps the state with its version. */
export const StoredPreferences = z.looseObject({ state: z.unknown(), version: z.number().optional() });
export type StoredPreferences = z.infer<typeof StoredPreferences>;
