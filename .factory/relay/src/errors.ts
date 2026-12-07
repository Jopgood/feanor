/** The message of anything thrown, for logs. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
