/** The message of anything thrown, for logs. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A request the caller can fix or retry, with the status to answer it with (api.ts, projects.ts). */
export class StatusError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

/** A 401 from GitHub on the user's own token: it expired or was revoked, so the console signs in again. */
export const signInAgain = (): StatusError => new StatusError(401, "Your GitHub sign-in has expired. Sign in again.");
