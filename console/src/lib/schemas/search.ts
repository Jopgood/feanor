import { z } from "zod";

/**
 * A query that nuqs parses, as the router reads it: each value a string, or a list when a key
 * repeats. Only the shape is checked here.
 */
export const QuerySearch = z.record(z.string(), z.union([z.string(), z.array(z.string())]));

/** The Activity routes' query: nuqs and the data-table schema parse each filter. */
export const ActivitySearch = QuerySearch;
export type ActivitySearch = z.infer<typeof ActivitySearch>;
