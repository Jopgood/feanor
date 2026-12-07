// Signed cookie payloads. A payload that doesn't parse reads as signed out.
import * as z from "zod";

/**
 * `feanor_console`: the console session. `tok` is the user's GitHub token, encrypted. `org` is the
 * Linear workspace from Connect Linear, when the user has connected one.
 */
export const ConsoleSession = z.looseObject({
	login: z.string().min(1),
	id: z.number(),
	tok: z.string().min(1),
	exp: z.number(),
	org: z.string().min(1).optional(),
});
export type ConsoleSession = z.infer<typeof ConsoleSession>;

/** `feanor_session`: the setup page's session, naming the Linear org and verified installations. */
export const SetupSession = z.looseObject({
	org: z.string().nullish(),
	inst: z.array(z.number()).optional(),
	exp: z.number(),
});
export type SetupSession = z.infer<typeof SetupSession>;
