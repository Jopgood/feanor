import { z } from "zod";

/**
 * The Activity routes' query, as the router reads it: each value a string, or a list when a key
 * repeats. Only the shape is checked here; nuqs and the data-table schema parse each filter.
 */
export const ActivitySearch = z.record(z.string(), z.union([z.string(), z.array(z.string())]));
export type ActivitySearch = z.infer<typeof ActivitySearch>;
