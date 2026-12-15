import { QueryClient } from "@tanstack/react-query";

/** One client for the app: every query in `src/data/` runs through it, and the router hands it to the loaders as context. */
export const queryClient = new QueryClient();
