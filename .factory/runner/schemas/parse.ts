// The one way the runner (and the relay, which imports it) checks outside data.
// A failure names the source and every failing path, so it reads the same everywhere.
import * as z from "zod";

export class SchemaError extends Error {
	readonly source: string;
	constructor(source: string, error: z.ZodError) {
		super(`${source}: ${z.prettifyError(error)}`);
		this.name = "SchemaError";
		this.source = source;
	}
}

/** Parses `data` with `schema`, or throws a `SchemaError` naming `source`. */
export function parse<S extends z.ZodType>(schema: S, data: unknown, source: string): z.infer<S> {
	const r = schema.safeParse(data);
	if (!r.success) throw new SchemaError(source, r.error);
	return r.data;
}

/** Like `parse`, but gives `null` and logs the error instead of throwing. */
export function parseOrNull<S extends z.ZodType>(
	schema: S,
	data: unknown,
	source: string,
	log: (line: string) => void = console.log,
): z.infer<S> | null {
	try {
		return parse(schema, data, source);
	} catch (e) {
		if (!(e instanceof SchemaError)) throw e;
		log(`::warning::${e.message}`);
		return null;
	}
}
