// Fakes the relay's tests share. Only tests import this file; the Worker doesn't.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";
import type { Mock, TestContext } from "node:test";
import type { AuthFn } from "./types/config.ts";
import type { Env } from "./types/env.ts";

/** A D1 database over node:sqlite, with `raw` for the test's own setup and checks. */
export type FakeD1 = D1Database & { raw: DatabaseSync };

/** An env for tests: `DB` is a `FakeD1` when the test needs one. */
export type TestEnv = Env & { DB: FakeD1 };

/** D1's statement methods the relay uses, over node:sqlite, with the migrations applied. */
export function d1(migrations: string[] = ["0001_init.sql", "0002_agent.sql", "0003_steps.sql", "0004_events_done.sql", "0005_budgets.sql", "0006_activity.sql"]): FakeD1 {
	const db = new DatabaseSync(":memory:");
	for (const f of migrations) db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
	const stmt = (sql: string, args: SQLInputValue[] = []) => ({
		bind: (...a: unknown[]) => stmt(sql, a.map((v) => (v === undefined ? null : (v as SQLInputValue)))), // D1 binds the same primitives
		first: async () => db.prepare(sql).get(...args) ?? null,
		run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
		all: async () => ({ results: db.prepare(sql).all(...args) }),
	});
	// The relay only calls prepare().bind().first|run|all, which this implements.
	return { prepare: (sql: string) => stmt(sql), raw: db } as unknown as FakeD1;
}

/** A D1 whose every query returns `rows` (for routes that only list). */
export function rowsDb(rows: Record<string, unknown>[]): D1Database {
	const stmt = { bind: () => stmt, all: async () => ({ results: rows }), first: async () => rows[0] ?? null };
	// Only prepare().bind?().all|first is called by the routes under test.
	return { prepare: () => stmt } as unknown as D1Database;
}

/** A test env from just the bindings a test needs; routes read nothing else. */
export function testEnv(bindings: Partial<Omit<Env, "DB">> & { DB?: D1Database } = {}): Env {
	// A missing DB is never read by the routes these tests call.
	return bindings as Env;
}

/** What a fake `fetch` receives: the URL as a string, and the init. */
export type FakeFetch = (url: string, init: RequestInit) => Promise<Response> | Response;

/** Replaces global `fetch` for one test with `impl`; returns the mock for `.mock.calls`/`.mock.restore()`. */
export function mockFetch(t: TestContext, impl: FakeFetch): Mock<typeof fetch> {
	return t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) =>
		impl(url instanceof Request ? url.url : String(url), init ?? {}),
	);
}

/** A request body sent as JSON, parsed. The fields a test reads are its own to declare. */
export function sentJson<T = Record<string, unknown>>(init: RequestInit | undefined): T {
	// Tests read back what the relay itself serialised; the caller names the fields it asserts.
	return (typeof init?.body === "string" ? JSON.parse(init.body) : undefined) as T;
}

/** A header value from an init's plain-object headers. */
export function header(init: RequestInit | undefined, name: string): string | undefined {
	const h = init?.headers;
	if (!h) return undefined;
	return new Headers(h).get(name) ?? undefined;
}

/** A minimal Response-like reply for fakes that only set `ok`, `status`, `json` and `text`. */
export function reply(data: unknown, ok = true, status = 200): Response {
	const body = status === 204 ? null : typeof data === "string" ? data : JSON.stringify(data);
	return new Response(body, { status: ok || status >= 400 ? status : 500 });
}

/** An `AuthFn` that hands out installation token `token` for any repository. */
export const fakeAuth =
	(token = "ghs"): AuthFn =>
	async (_env, _access, repo) => ({ repo, token });

/** An ExecutionContext that keeps what `waitUntil` was given; `settled()` awaits it all. */
export type FakeCtx = ExecutionContext & { settled(): Promise<unknown[]> };

export function fakeCtx(): FakeCtx {
	const pending: Promise<unknown>[] = [];
	// The relay only calls waitUntil; the runtime's other members are never read.
	return {
		waitUntil: (p: Promise<unknown>) => void pending.push(p),
		passThroughOnException: () => {},
		settled: () => Promise.all(pending),
	} as unknown as FakeCtx;
}

/**
 * `fetch` that refuses the wrong `this`, as Workers' does: called as a method of another object
 * (`deps.fetch(…)`), it throws "Illegal invocation". Node's own fetch doesn't mind, so pass this one
 * where the code under test may keep `fetch` on an object.
 */
export function workersFetch(this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation: function called with incorrect `this` reference.");
	return fetch(input, init);
}
