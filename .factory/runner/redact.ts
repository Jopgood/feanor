// Takes secrets out of a stage's transcript before anything leaves the job (specs/run-traces.md,
// Redaction and Images). `redactLine` replaces every value the job holds, in each form it can take,
// and the common token formats. `findKnownValue` then searches the finished output again, on its own,
// so a value that was missed stops the output rather than being published.
import type { Secret } from "./types/trace.ts";
import type { Env } from "./types/io.ts";

/** Values shorter than this are skipped: they would match ordinary text. */
export const MIN_SECRET = 8;

const SECRET_NAME = /TOKEN|SECRET|KEY|PASSWORD|CREDENTIAL|PRIVATE/i;

/** The secrets in a job's environment, then every GitHub token the run has held (app-token.ts). */
export function knownSecrets(env: Env, tokens: readonly string[] = []): Secret[] {
	const found = new Map<string, string>();
	const add = (name: string, value: string) => {
		for (const v of [value, value.trim(), ...value.split(/\r?\n/).map((l) => l.trim())]) if (v.length >= MIN_SECRET && !found.has(v)) found.set(v, name);
	};
	for (const [name, value] of Object.entries(env)) if (value && SECRET_NAME.test(name)) add(name, value);
	for (const t of tokens) add("GITHUB_APP_TOKEN", t);
	return [...found].map(([value, name]) => ({ name, value }));
}

// ---------- the forms of a value ----------

const jsonEscape = (s: string): string => JSON.stringify(s).slice(1, -1);
const asciiEscape = (s: string): string => s.replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const lowerHex = (s: string): string => s.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase());

/** `encodeURIComponent` throws on a lone surrogate; such a value has no URL-encoded form. */
function urlForms(s: string): string[] {
	try {
		const strict = encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
		return [encodeURIComponent(s), strict, strict.replaceAll("%20", "+")].flatMap((f) => [f, lowerHex(f)]);
	} catch {
		return [];
	}
}

/**
 * The part of a value's base64 that doesn't depend on what is around it, at each of the three byte
 * offsets it can start at. Offset 0 covers git's `x-access-token:<token>` (15 bytes before it).
 */
function base64Forms(s: string): string[] {
	const bytes = Buffer.from(s, "utf8");
	return [0, 1, 2].flatMap((offset) => {
		const all = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64");
		const core = all.slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
		return [core, core.replaceAll("+", "-").replaceAll("/", "_")];
	});
}

/** Every form a value is searched for in. */
export function formsOf(value: string): string[] {
	const json = jsonEscape(value);
	const forms = [value, json, jsonEscape(json), asciiEscape(json), jsonEscape(asciiEscape(json)), ...urlForms(value), ...base64Forms(value)];
	return [...new Set(forms)].filter((f) => f.length >= MIN_SECRET);
}

// ---------- finding values ----------

interface Match {
	start: number;
	end: number;
	name: string;
}

interface Needle {
	name: string;
	form: string;
	/** The fewest characters from either end that count as the value cut short. */
	least: number;
}

/** A line break, real or escaped, and the indent after it: `base64` and terminals wrap long values. */
const WRAP = /(?:[\r\n]|\\+[rn])+[ \t]*/g;

/**
 * How much of a value has to be there to count as the value cut short: half of it, between 8 and 16
 * characters. A file path only counts whole, since its start is in every other path, and a URL's
 * origin isn't secret.
 */
function leastPart(value: string, form: string): number {
	if (/^(?:[/~.]|[A-Za-z]:\\)/.test(value)) return form.length;
	const least = Math.min(16, Math.max(MIN_SECRET, Math.ceil(form.length / 2)));
	const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(value)?.[0].length ?? 0;
	return Math.min(form.length, Math.ceil((origin * form.length) / value.length) + least);
}

const needlesOf = (secrets: readonly Secret[]): Needle[] =>
	secrets.flatMap(({ name, value }) =>
		formsOf(value).map((f) => {
			const form = f.replace(WRAP, "");
			return { name, form, least: leastPart(value, form) };
		}),
	).filter((n) => n.form.length >= MIN_SECRET);

/** Finds each needle in `text`, whole or cut short at either end. */
function findNeedles(text: string, needles: readonly Needle[]): Match[] {
	const out: Match[] = [];
	for (const { name, form, least } of needles) {
		const head = form.slice(0, least);
		for (let at = text.indexOf(head); at !== -1; ) {
			let n = least;
			while (n < form.length && text[at + n] === form[n]) n++;
			out.push({ start: at, end: at + n, name });
			at = text.indexOf(head, at + n);
		}
		if (least === form.length) continue;
		const tail = form.slice(-least);
		for (let at = text.indexOf(tail); at !== -1; at = text.indexOf(tail, at + least)) {
			let n = least;
			while (n < form.length && at + least - n - 1 >= 0 && text[at + least - n - 1] === form[form.length - n - 1]) n++;
			out.push({ start: at + least - n, end: at + least, name });
		}
	}
	return out;
}

/** `text` without its line wraps, and a way back to the positions in `text`. */
function unwrap(text: string): { text: string; at: (i: number) => number } | null {
	const parts: { from: number; to: number }[] = [];
	let out = "";
	let last = 0;
	for (const m of text.matchAll(WRAP)) {
		parts.push({ from: out.length, to: last });
		out += text.slice(last, m.index);
		last = m.index + m[0].length;
	}
	if (!parts.length) return null;
	parts.push({ from: out.length, to: last });
	out += text.slice(last);
	const at = (i: number): number => {
		let lo = 0;
		let hi = parts.length - 1;
		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			if ((parts[mid]?.from ?? 0) <= i) lo = mid;
			else hi = mid - 1;
		}
		const part = parts[lo] ?? { from: 0, to: 0 };
		return part.to + (i - part.from);
	};
	return { text: out, at };
}

// ---------- common formats ----------

/** Each pattern's first group is the secret when it has one, else the whole match is. Repeats are bounded or simple, so none backtracks for long. */
const FORMATS: readonly (readonly [string, RegExp])[] = [
	["github-token", /\bgh[pousr]_[A-Za-z0-9_.-]{16,}/dg],
	["github-token", /\bgithub_pat_[A-Za-z0-9_]{16,}/dg],
	["anthropic-key", /\bsk-ant-[A-Za-z0-9_-]{10,}/dg],
	["openai-key", /\bsk-(?!ant-)[A-Za-z0-9_-]{20,}/dg],
	["aws-key", /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/dg],
	["aws-secret", /\baws_?(?:secret_?access_?key|session_?token)\\?["']?\s{0,5}[:=]\s{0,5}\\?["']?([A-Za-z0-9/+=]{20,})/dgi],
	["google-key", /\bAIza[A-Za-z0-9_-]{30,}/dg],
	["google-token", /\bya29\.[A-Za-z0-9_.-]{20,}/dg],
	["google-secret", /\bGOCSPX-[A-Za-z0-9_-]{16,}/dg],
	["slack-token", /\bxox[a-z]-[A-Za-z0-9-]{10,}/dg],
	["slack-token", /\bxapp-[A-Za-z0-9-]{10,}/dg],
	["slack-webhook", /hooks\.slack\.com\/(?:services|workflows|triggers)\/([A-Za-z0-9_/-]{10,})/dg],
	["linear-token", /\blin_[a-z]{2,10}_[A-Za-z0-9_-]{16,}/dg],
	["stripe-key", /\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/dg],
	["npm-token", /\bnpm_[A-Za-z0-9]{30,}/dg],
	["webhook-secret", /\bwhsec_[A-Za-z0-9+/=_-]{16,}/dg],
	// The signature is optional: output can be cut before it.
	["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/dg],
	["private-key", /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[^-]*(?:-{1,4}[^-]+)*-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/dg],
	// Cut before its END line.
	["private-key", /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----((?:[A-Za-z0-9+/=\s:,\u2192]|-(?!--)|\\+[rnt])+)/dg],
	["url-password", /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@"'`]{0,200}:([^\s/@"'`]{1,2000})@/dgi],
	["authorization", /\bauthorization\\*["'`]?\s{0,5}[:=]\s{0,5}\\*["'`]?(?:[A-Za-z][\w-]{1,19}\s{1,5})?([^\s"'`\\,;$<{][^\s"'`\\,;]{7,})/dgi],
];

function findFormats(text: string): Match[] {
	return FORMATS.flatMap(([name, re]) =>
		[...text.matchAll(re)].flatMap((m) => {
			const at = m.indices?.[1] ?? m.indices?.[0];
			return at ? [{ start: at[0], end: at[1], name }] : [];
		}),
	);
}

/** Replaces each match with `[redacted:<name>]`; matches that touch become one, named after the longest. */
function replace(text: string, matches: Match[]): string {
	if (!matches.length) return text;
	matches.sort((a, b) => a.start - b.start || b.end - a.end);
	const merged: (Match & { longest: number })[] = [];
	for (const m of matches) {
		const last = merged.at(-1);
		const length = m.end - m.start;
		if (!last || m.start > last.end) merged.push({ ...m, longest: length });
		else {
			if (length > last.longest) Object.assign(last, { name: m.name, longest: length });
			last.end = Math.max(last.end, m.end);
		}
	}
	let out = "";
	let at = 0;
	for (const m of merged) {
		out += `${text.slice(at, m.start)}[redacted:${m.name}]`;
		at = m.end;
	}
	return out + text.slice(at);
}

// ---------- images ----------

/** The fields that hold a file's base64: message content, Claude Code's own copy, MCP and notebooks. */
const FILE_FIELDS = new Set(["data", "base64", "blob", "image_data"]);
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;
const DATA_URL = /data:([\w.+-]+\/[\w.+-]+)(?:;[\w=.-]+)*;base64,([A-Za-z0-9+/=_-]+)/g;

const removed = (type: string, base64: string): string => `[removed: ${type}, ${Buffer.byteLength(base64, "base64")} bytes]`;

/** The file type beside a base64 field, when the object says it holds a file. */
function fileType(o: Record<string, unknown>): string | null {
	if (o.type === "text") return null;
	for (const k of ["media_type", "mimeType", "mime_type", "type"]) {
		const v = o[k];
		if (typeof v === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(v)) return v;
	}
	return o.type === "base64" || o.type === "image" || typeof o.originalSize === "number" ? "file" : null;
}

// ---------- redaction ----------

export interface RedactOptions {
	/** Keep images and other base64 files (`traces.images`). */
	images?: boolean;
}

/** A function that redacts one parsed transcript line: every string, number and object key in it. */
export function redactor(secrets: readonly Secret[], { images = false }: RedactOptions = {}): (value: unknown) => unknown {
	const needles = needlesOf(secrets);
	const text = (s: string): string => {
		const t = images ? s : s.replace(DATA_URL, (_, type: string, data: string) => removed(type, data));
		const matches = [...findNeedles(t, needles), ...findFormats(t)];
		const flat = unwrap(t);
		if (flat) for (const m of findNeedles(flat.text, needles)) matches.push({ ...m, start: flat.at(m.start), end: flat.at(m.end - 1) + 1 });
		return replace(t, matches);
	};
	const field = (o: Record<string, unknown>, k: string, v: unknown): unknown => {
		if (typeof v !== "string") return walk(v);
		// A header given as an object has its name and value apart, so no pattern sees both.
		if (/^(?:proxy-)?authorization$/i.test(k)) return "[redacted:authorization]";
		if (!images && FILE_FIELDS.has(k)) {
			const type = fileType(o);
			if (type && BASE64.test(v)) return removed(type, v);
		}
		return text(v);
	};
	const walk = (v: unknown): unknown => {
		if (typeof v === "string") return text(v);
		if (typeof v === "number") {
			const s = String(v);
			const r = s.length < MIN_SECRET ? s : replace(s, findNeedles(s, needles));
			return r === s ? v : r;
		}
		if (Array.isArray(v)) return v.map(walk);
		if (typeof v !== "object" || v === null) return v;
		const o: Record<string, unknown> = { ...v };
		return Object.fromEntries(Object.entries(o).map(([k, x]) => [text(k), field(o, k, x)]));
	};
	return walk;
}

/** A raw transcript line, parsed and redacted. One that isn't valid JSON becomes a note of its size. */
export function redactLine(line: string, redact: (value: unknown) => unknown): unknown {
	let data: unknown;
	try {
		data = JSON.parse(line);
	} catch {
		return { type: "feanor.invalid_line", bytes: Buffer.byteLength(line) };
	}
	return redact(data);
}

/**
 * Searches finished output for every known value, in every form, and names the first one found.
 * It shares no matching code with `redactor`, only the list of forms.
 */
export function findKnownValue(output: string, secrets: readonly Secret[]): string | null {
	const flat = output.replace(WRAP, "");
	for (const { name, value } of secrets)
		for (const form of formsOf(value)) {
			const unwrapped = form.replace(WRAP, "");
			if (output.includes(form) || (unwrapped.length >= MIN_SECRET && flat.includes(unwrapped))) return name;
		}
	return null;
}
