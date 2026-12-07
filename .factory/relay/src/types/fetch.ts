// Injectable `fetch`, so tests pass fakes.

/** The part of `fetch` the relay uses: always a string URL. */
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
