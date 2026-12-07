// Request bodies, parsed after authentication. A body that doesn't match its
// schema is the client's mistake: index.ts and api.ts answer it with 400 and the
// error text. Any other SchemaError is a bad upstream response, never a 400.
import type * as z from "zod";
import { SchemaError } from "../../runner/schemas/parse.ts";

export class BodyError extends SchemaError {}

/** Parses a request body with `schema`, or throws a `BodyError` naming `source`. */
export function parseBody<S extends z.ZodType>(schema: S, data: unknown, source: string): z.infer<S> {
	const r = schema.safeParse(data);
	if (!r.success) throw new BodyError(source, r.error);
	return r.data;
}
