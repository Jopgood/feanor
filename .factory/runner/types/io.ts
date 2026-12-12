// Injectable I/O for the runner's functions, so tests pass fakes.
import type { spawnSync } from "node:child_process";

/** Environment variables: `process.env` or a plain object in tests. */
export type Env = Record<string, string | undefined>;

/** The part of `fetch` the runner uses: always a string URL. */
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** Runs `gh` with `args`, `input` on stdin, and returns stdout. */
export type GhFn = (args: string[], input?: string) => string;

export type Log = (line: string) => void;

export type RunFn = (...args: Parameters<typeof spawnSync>) => unknown;

/** Option bags. */
export interface RelayOptions {
	env?: Env;
	fetchFn?: FetchFn;
	/** How long to wait before retrying a request that failed on the network. */
	retryDelayMs?: number;
}

export interface AppTokenOptions extends RelayOptions {
	now?: number;
	log?: Log;
	run?: RunFn;
}

export interface UploadOptions extends RelayOptions {
	dry?: boolean;
}
