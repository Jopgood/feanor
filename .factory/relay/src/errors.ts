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
