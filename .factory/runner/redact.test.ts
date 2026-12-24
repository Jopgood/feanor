import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findKnownValue, formsOf, knownSecrets, redactLine, redactor } from "./redact.ts";
import type { Secret } from "./types/trace.ts";

// Every credential here is made up. The common formats are put together from parts, so that no
// scanner takes this file for a leak.
const TOKEN = "Zq7wLm2Xv9Rt4Kp8Bn3Hs6Yd1Gf5Jc0Q";
const secret = (value: string, name = "MY_SECRET"): Secret[] => [{ name, value }];
const clean = (s: unknown, secrets: Secret[] = secret(TOKEN), images = false) => redactor(secrets, { images })(s);

test("knownSecrets: secrets by name, long enough to match, multi-line values line by line, and held tokens", () => {
	const found = knownSecrets({ GH_TOKEN: "gh-token-value", MY_password: "pass word 1", PATH: "/usr/bin", SHORT_KEY: "abc", EMPTY_TOKEN: "", DEPLOY_PRIVATE: "line one is long\nshort\nline three is long" }, ["earlier-app-token"]);
	const values = Object.fromEntries(found.map((s) => [s.value, s.name]));
	assert.equal(values["gh-token-value"], "GH_TOKEN");
	assert.equal(values["pass word 1"], "MY_password");
	assert.equal(values["line one is long"], "DEPLOY_PRIVATE");
	assert.equal(values["line three is long"], "DEPLOY_PRIVATE");
	assert.equal(values["earlier-app-token"], "GITHUB_APP_TOKEN");
	assert.ok(!found.some((s) => ["/usr/bin", "abc", "short"].includes(s.value)));
	for (const n of ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "ACTIONS_RUNTIME_TOKEN", "GITHUB_TOKEN", "AWS_CREDENTIAL_X"])
		assert.equal(knownSecrets({ [n]: "some-long-value" })[0]?.name, n);
});

test("a value is redacted raw, JSON-escaped, URL-encoded and base64-encoded, in strings, keys and numbers", () => {
	const odd = 'pa"ss\\wörd/+ &\n#two=lines!';
	const text = (v: string) => clean(`before ${v} after`, secret(odd));
	const json = JSON.stringify(odd).slice(1, -1);
	for (const v of [odd, json, JSON.stringify(json).slice(1, -1), encodeURIComponent(odd), encodeURIComponent(odd).toLowerCase(), new URLSearchParams({ a: odd }).toString().slice(2)])
		assert.equal(text(v), "before [redacted:MY_SECRET] after", v);
	assert.deepEqual(clean({ [TOKEN]: [`x${TOKEN}`, { n: 1 }] }), { "[redacted:MY_SECRET]": ["x[redacted:MY_SECRET]", { n: 1 }] });
	assert.deepEqual(clean({ n: 1234567890, m: 12 }, secret("1234567890")), { n: "[redacted:MY_SECRET]", m: 12 });
});

test("base64 is found at every byte offset, in both alphabets, and across line wraps", () => {
	for (const before of ["", "a", "ab", "x-access-token:", "user:"])
		for (const encoding of ["base64", "base64url"] as const) {
			const b64 = Buffer.from(`${before}${TOKEN}:tail`).toString(encoding);
			const out = String(clean(`AUTHORIZED ${b64} end`));
			assert.match(out, /\[redacted:MY_SECRET\]/, `${before} ${encoding}`);
			assert.equal(findKnownValue(out, secret(TOKEN)), null);
		}
	const long = TOKEN.repeat(4);
	const wrapped = (Buffer.from(long).toString("base64").match(/.{1,76}/g) ?? []).join("\n");
	for (const text of [wrapped, wrapped.replaceAll("\n", "\\n"), wrapped.replaceAll("\n", "\r\n    ")]) {
		const out = String(clean(`start\n${text}\nend`, secret(long)));
		assert.match(out, /^start(?:\n|\\n)\[redacted:MY_SECRET\]\S{0,4}\nend$/);
	}
});

test("a value cut short at either end is redacted, but a path's or a URL's ordinary start isn't", () => {
	assert.equal(clean(`log: ${TOKEN.slice(0, 20)}`), "log: [redacted:MY_SECRET]");
	assert.equal(clean(`${TOKEN.slice(0, 18)}… [truncated] …${TOKEN.slice(-18)} end`), "[redacted:MY_SECRET]… [truncated] …[redacted:MY_SECRET] end");
	const path = secret("/home/runner/work/_temp/credentials.json");
	assert.equal(clean("cat /home/runner/work/app/index.ts", path), "cat /home/runner/work/app/index.ts");
	assert.equal(clean("cat /home/runner/work/_temp/credentials.json", path), "cat [redacted:MY_SECRET]");
	const url = secret("https://api.example.com/hooks/T0123/abcdefghijkl");
	assert.equal(clean("see https://api.example.com/docs", url), "see https://api.example.com/docs");
	assert.equal(clean(`https://api.example.com/hooks/T0123/abcdefg`, url), "[redacted:MY_SECRET]");
});

test("two values that start alike are both redacted whole", () => {
	const a = `ghx-same-start-0000-${"a".repeat(20)}`;
	const b = `ghx-same-start-0000-${"b".repeat(20)}`;
	const both: Secret[] = [{ name: "A", value: a }, { name: "B", value: b }];
	assert.equal(clean(`${a} ${b}`, both), "[redacted:A] [redacted:B]");
});

test("common formats are redacted without being known", () => {
	const r = (n: number) => "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY".repeat(4).slice(0, n);
	const cases: [string, string][] = [
		["github-token", `ghs${"_"}${r(36)}`],
		["github-token", `github${"_"}pat_${r(40)}`],
		["anthropic-key", `sk-${"ant"}-oat01-${r(40)}`],
		["openai-key", `sk-${"proj"}-${r(40)}`],
		["aws-key", `AK${"IA"}${"ABCDEFGH23456789"}`],
		["google-key", `AI${"za"}${r(35)}`],
		["slack-token", `xo${"xb"}-1234567890-${r(20)}`],
		["linear-token", `lin${"_"}api_${r(40)}`],
		["stripe-key", `sk${"_"}live_${r(24)}`],
		["npm-token", `npm${"_"}${r(36)}`],
		["webhook-secret", `wh${"sec"}_${r(32)}`],
		["jwt", `ey${"J"}${r(20)}.${r(30)}.${r(30)}`],
	];
	for (const [name, value] of cases) assert.equal(clean(`x ${value} y`, []), `x [redacted:${name}] y`, name);
	assert.equal(clean(`postgres://admin:${r(12)}@db.example/x`, []), "postgres://admin:[redacted:url-password]@db.example/x");
	for (const h of [`Authorization: Bearer ${r(20)}`, `"authorization": "Basic ${r(20)}"`, `-H 'Authorization: ${r(20)}'`, `Authorization: Negotiate ${r(20)}`]) assert.ok(!String(clean(h, [])).includes(r(20)), h);
	assert.deepEqual(clean({ headers: { Authorization: `Custom ${r(20)}` } }, []), { headers: { Authorization: "[redacted:authorization]" } });
	const key = (label: string) => `-----${label} RSA PRIVATE KEY-----`;
	const block = `${key("BEGIN")}\n${r(64)}\n${r(64)}\n`;
	assert.equal(clean(`a\n${block}${key("END")}\nb`, []), "a\n[redacted:private-key]\nb");
	assert.ok(!String(clean(`a\n${block}`, [])).includes(r(20)), "cut before its END line");
	// Ordinary text stays as it is.
	for (const s of ["task-list-of-some-long-kebab-name", "Authorization: Bearer ${token}", "https://example.com/a:b@c", "sk-short", "git commit -m 'npm_config'"]) assert.equal(clean(s, []), s);
});

test("a line that isn't valid JSON becomes a note of its size", () => {
	assert.deepEqual(redactLine(`{"cut": "${TOKEN}`, redactor(secret(TOKEN))), { type: "feanor.invalid_line", bytes: 9 + TOKEN.length });
});

test("findKnownValue finds each form in finished output, and names the secret", () => {
	const value = 'odd "value" / with ü';
	for (const form of formsOf(value)) assert.equal(findKnownValue(`{"a":"x${form}"}`, secret(value)), "MY_SECRET", form);
	assert.equal(findKnownValue('{"a":"nothing"}', secret(value)), null);
});

test("images are replaced with their type and size, unless they are kept", () => {
	const lines = readFileSync(new URL("./fixtures/transcript-real.jsonl", import.meta.url), "utf8").split("\n").filter((l) => l.includes('"image"'));
	assert.equal(lines.length, 2);
	const off = lines.map((l) => JSON.stringify(redactLine(l, redactor([]))));
	const on = lines.map((l) => JSON.stringify(redactLine(l, redactor([], { images: true }))));
	for (const l of off) {
		assert.ok(!l.includes("iVBOR"));
		// In the message, and in Claude Code's own copy of the result.
		assert.equal(l.match(/\[removed: image\/png, 70 bytes\]/g)?.length, 2);
	}
	assert.deepEqual(on, lines);
	const other = { text: "see data:image/gif;base64,R0lGODlhAQABAAAAACw= here", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQK" }, mcp: { type: "image", mimeType: "image/webp", data: "UklGRg==" } };
	assert.deepEqual(clean(other, []), {
		text: "see [removed: image/gif, 14 bytes] here",
		source: { type: "base64", media_type: "application/pdf", data: "[removed: application/pdf, 9 bytes]" },
		mcp: { type: "image", mimeType: "image/webp", data: "[removed: image/webp, 4 bytes]" },
	});
	assert.deepEqual(clean(other, [], true), other);
	// Data that isn't a file is kept.
	assert.deepEqual(clean({ data: "hello", type: "text" }, []), { data: "hello", type: "text" });
});

test("redacting a large line stays fast", () => {
	const started = Date.now();
	clean({ a: "lorem ipsum https://x.y/ ".repeat(40_000), b: "a".repeat(1_000_000), c: "-----BEGIN PRIVATE KEY-----".repeat(200) });
	assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
});
