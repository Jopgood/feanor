// `GET /api/activity`'s query parameters (the data-table-filters list contract), and the D1 rows
// its queries return (src/activity-query.ts). Unknown parameters are ignored, as the contract asks.
import * as z from "zod";

const MAX_SIZE = 200;

/** A comma list, as checkbox filters send it: `?level=error,warn`. */
const List = z
	.string()
	.max(4000)
	.transform((s) => s.split(",").map((v) => v.trim()).filter(Boolean))
	.pipe(z.array(z.string().max(200)).max(50));

/** `from-to`, both whole and inclusive: a slider (`?duration=100-3000`) or epoch ms (`?at=…-…`). */
const Range = z
	.string()
	.regex(/^\d{1,16}-\d{1,16}$/, "must be written min-max")
	.transform((s) => {
		const [from = 0, to = 0] = s.split("-").map(Number);
		return { from, to };
	});

const Int = (digits: number) => z.string().regex(new RegExp(`^\\d{1,${digits}}$`), "must be a whole number").transform(Number);

export const ActivityQuery = z.looseObject({
	/**
	 * `all` for every repository the session sees; it is also what no `repo` means. `task`, with
	 * `repo` and `issue`, counts `totalRowCount` over that task's rows only.
	 */
	scope: z.string().optional(),
	/** A watchdog flag's state: `open`, or `cleared` by later progress. Rows of other kinds have none. */
	flag: List.optional(),
	level: List.optional(),
	source: List.optional(),
	kind: List.optional(),
	outcome: List.optional(),
	integration: List.optional(),
	repo: List.transform((l) => l.map((r) => r.toLowerCase())).optional(),
	stage: List.optional(),
	issue: Int(9).optional(),
	external_ref: z.string().max(200).optional(),
	/** The Actions run ID; `run_id` (the column's key) reads the same. */
	run: Int(20).transform(String).optional(),
	run_id: Int(20).transform(String).optional(),
	/** The duration slider, in ms; `duration_ms` (the column's key) reads the same. */
	duration: Range.optional(),
	duration_ms: Range.optional(),
	at: Range.optional(),
	cursor: Int(16).optional(),
	direction: z.enum(["next", "prev"]).optional(),
	size: Int(6).pipe(z.number().int().min(1)).transform((n) => Math.min(n, MAX_SIZE)).optional(),
	/** Newest first (the default), or oldest first for a task's timeline. */
	sort: z.enum(["at.desc", "at.asc"], { error: "only at.desc and at.asc are supported" }).optional(),
	_meta: z.enum(["true", "false"]).optional(),
});
export type ActivityQuery = z.infer<typeof ActivityQuery>;

/** An `activity` row as stored. */
export const ActivityRow = z.looseObject({
	id: z.string(),
	at: z.number(),
	level: z.string(),
	source: z.string(),
	kind: z.string(),
	outcome: z.string(),
	integration: z.string().nullable(),
	account: z.string().nullable(),
	external_ref: z.string().nullable(),
	external_session: z.string().nullable(),
	repo: z.string().nullable(),
	issue: z.number().nullable(),
	run_id: z.string().nullable(),
	stage: z.string().nullable(),
	delivery_id: z.string().nullable(),
	duration_ms: z.number().nullable(),
	cost_usd: z.number().nullable(),
	message: z.string(),
	data: z.string().nullable(),
});
export type ActivityRow = z.infer<typeof ActivityRow>;

/** A row of the `GET /api/activity` list: as stored, with its watchdog flag's state. */
export const ListedRow = z.looseObject({ ...ActivityRow.shape, flag: z.enum(["open", "cleared"]).nullable() });

/** `SELECT <column> AS value, count(*) AS total … GROUP BY <column>`. */
export const FacetRow = z.looseObject({ value: z.union([z.string(), z.number()]), total: z.number() });

/** `SELECT min(…) AS min, max(…) AS max, count(*) AS total`. */
export const BoundsRow = z.looseObject({ min: z.number().nullable(), max: z.number().nullable(), total: z.number() });

/** `SELECT <bucket> AS bucket, level, count(*) AS n … GROUP BY bucket, level`. */
export const ChartRow = z.looseObject({ bucket: z.number(), level: z.string(), n: z.number() });

/** A task's integration IDs from its earlier rows. */
export const TaskRefRow = z.looseObject({ external_ref: z.string().nullable(), account: z.string().nullable() });
export type TaskRefRow = z.infer<typeof TaskRefRow>;

/** `SELECT at`. */
export const AtRow = z.looseObject({ at: z.number() });
