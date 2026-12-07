// Fakes the runner's tests share.

/** One call a fake `fetch` saw. */
export interface FetchCall {
	url: string;
	init?: RequestInit | undefined;
}
