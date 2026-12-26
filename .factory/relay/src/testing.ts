// Fakes the relay's tests share. Only tests import this file; the Worker doesn't.
import { createSign, generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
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
export function d1(migrations: string[] = ["0001_init.sql", "0002_agent.sql", "0003_steps.sql", "0004_events_done.sql", "0005_budgets.sql", "0006_activity.sql", "0007_traces.sql", "0008_reviews.sql", "0009_integrations.sql", "0010_standalone.sql", "0011_steps_outputs.sql", "0012_review_outcomes.sql"]): FakeD1 {
	const db = new DatabaseSync(":memory:");
	for (const f of migrations) db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
	const exec = (sql: string, args: SQLInputValue[]) => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } });
	const stmt = (sql: string, args: SQLInputValue[] = []) => ({
		sql,
		args,
		bind: (...a: unknown[]) => stmt(sql, a.map((v) => (v === undefined ? null : (v as SQLInputValue)))), // D1 binds the same primitives
		first: async () => db.prepare(sql).get(...args) ?? null,
		run: async () => exec(sql, args),
		all: async () => ({ results: db.prepare(sql).all(...args) }),
	});
	/** One transaction, as D1's batch: all of it or none. */
	const batch = async (all: ReturnType<typeof stmt>[]) => {
		db.exec("BEGIN");
		try {
			const out = all.map((s) => exec(s.sql, s.args));
			db.exec("COMMIT");
			return out;
		} catch (e) {
			db.exec("ROLLBACK");
			throw e;
		}
	};
	// The relay only calls batch() and prepare().bind().first|run|all, which this implements.
	return { prepare: (sql: string) => stmt(sql), batch, raw: db } as unknown as FakeD1;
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

/** A stand-in for GitHub's OIDC issuer: its key set, and tokens for `origin` from Feanor's workflow in o/r. */
export function fakeOidc(origin: string) {
	const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
	const token = (over: Record<string, unknown> = {}, key: KeyObject = privateKey): string => {
		const now = Math.floor(Date.now() / 1000);
		const claims = {
			iss: "https://token.actions.githubusercontent.com",
			aud: origin,
			repository: "o/r",
			// A repository calling Feanor's reusable workflow at its version tag.
			job_workflow_ref: "Jopgood/feanor/.github/workflows/factory.yml@refs/tags/v1",
			event_name: "issues",
			iat: now,
			exp: now + 300,
			...over,
		};
		const input = `${b64({ alg: "RS256", kid: "k1", typ: "JWT" })}.${b64(claims)}`;
		return `${input}.${createSign("RSA-SHA256").update(input).sign(key).toString("base64url")}`;
	};
	return { privateKey, token, jwks: { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }] } };
}

/** An R2 bucket in memory: `objects` by key, `calls` in order, and `fail` to make one method throw. */
export type FakeR2 = R2Bucket & { objects: Map<string, Uint8Array>; calls: string[]; fail: string | null };

export function fakeR2(): FakeR2 {
	const objects = new Map<string, Uint8Array>();
	const called = (what: string, detail: string) => {
		bucket.calls.push(`${what} ${detail}`);
		if (bucket.fail === what) throw new Error("R2 is down");
	};
	const bucket = {
		objects,
		calls: [] as string[],
		fail: null as string | null,
		async put(key: string, value: ReadableStream | Uint8Array, options?: { onlyIf?: Headers }) {
			called("put", key);
			if (options?.onlyIf?.get("If-None-Match") === "*" && objects.has(key)) return null;
			const bytes = new Uint8Array(await new Response(value).arrayBuffer());
			objects.set(key, bytes);
			return { key, size: bytes.length };
		},
		async head(key: string) {
			called("head", key);
			const bytes = objects.get(key);
			return bytes ? { key, size: bytes.length } : null;
		},
		async get(key: string) {
			called("get", key);
			const bytes = objects.get(key);
			return bytes ? { key, size: bytes.length, body: new Response(new Uint8Array(bytes)).body } : null;
		},
		async delete(keys: string | string[]) {
			called("delete", String([keys].flat().length));
			for (const k of [keys].flat()) objects.delete(k);
		},
	};
	// The relay only calls put, head, get and delete, which this implements.
	return bucket as unknown as FakeR2;
}
