import { QueryClient } from "@tanstack/react-query";

/** One client for the app; the Activity view reads `/api/activity` through it. */
export const queryClient = new QueryClient();
