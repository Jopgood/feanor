// D1 reads, each row checked against its schema (schemas/d1.ts).
import type * as z from "zod";
import { parse } from "../../runner/schemas/parse.ts";

/** The first row of `stmt`, or null. */
export async function first<S extends z.ZodType>(schema: S, stmt: D1PreparedStatement, source: string): Promise<z.infer<S> | null> {
	const row = await stmt.first();
	return row === null ? null : parse(schema, row, `D1 ${source}`);
}

/** Every row of `stmt`. */
export async function all<S extends z.ZodType>(schema: S, stmt: D1PreparedStatement, source: string): Promise<z.infer<S>[]> {
	const { results } = await stmt.all();
	return (results ?? []).map((row, i) => parse(schema, row, `D1 ${source} row ${i}`));
}
