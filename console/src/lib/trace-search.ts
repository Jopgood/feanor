// The trace page's query (specs/run-traces.md, behavior 22): the open span, the search and "Errors
// only", so a copied link opens the same view. Like the Activity filters, nuqs reads and writes it.
import { parseAsBoolean, parseAsInteger, parseAsString } from "nuqs/server";

export const traceSearch = {
	/** The open span's `seq`. */
	span: parseAsInteger,
	q: parseAsString.withDefault(""),
	errors: parseAsBoolean.withDefault(false),
};
