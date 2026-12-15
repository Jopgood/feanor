// `GET /api/me`: who is signed in, for the sidebar footer.
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { get, POLLED } from "./client.ts";
import { keys } from "./keys.ts";

export const Me = z.looseObject({ user: z.string().nullable() });
export type Me = z.infer<typeof Me>;

export const meQuery = () => queryOptions({ queryKey: keys.me(), queryFn: ({ signal }) => get("/api/me", Me, signal), ...POLLED });
