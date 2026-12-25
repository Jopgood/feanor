// Images added to a task written in the console (New task). They are private: each is an object in R2,
// in the optional TRACES binding, which only a signed-in user who can push to the repository and the
// repository's own runs can read. So GitHub can't show them on the tracking issue, which links to them.
//
//   GET  /api/repos/:owner/:repo/uploads        whether this relay takes images, and which
//   POST /api/repos/:owner/:repo/uploads        an image as the body; answers its address
//   GET  /api/repos/:owner/:repo/uploads/:id    the image
//   GET  /runner/attachment?integration=console&url=…   the same, for a run (integrations/console.ts)
//
// A row is written before its object and deleted after it, so there is never an object that no row
// leads to. An image no task uses goes after a day, and the others after UPLOAD_RETENTION_DAYS.
import { addUpload, deleteUploads, expiredUploads, findUpload } from "./data/uploads.ts";
import { StatusError } from "./errors.ts";
import { days, expiry } from "./retention.ts";
import type { UploadRow } from "./schemas/d1.ts";
import type { Access, UserAccess } from "./types/access.ts";
import type { Env } from "./types/env.ts";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** GitHub, the browser and the agents all read these. No SVG: it can carry scripts. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
const DEFAULT_KEEP_DAYS = 90;
/** How long an image waits for its task to be created. */
const UNUSED_MS = 24 * 60 * 60_000;
const PRUNE_LIMIT = 500;

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const PATH = new RegExp(`^/api/repos/([\\w.-]+/[\\w.-]+)/uploads/(${ID})$`);
const keyOf = (u: Pick<UploadRow, "id" | "repo">): string => `uploads/${u.repo}/${u.id}`;
const json = (data: unknown) => Response.json(data, { headers: { "Cache-Control": "no-store" } });

/** The addresses in `text` of images of `repo` on the console at `origin`, and their IDs, once each. */
export function uploadsIn(text: string, origin: string, repo: string): { id: string; url: string }[] {
	const found = new Map<string, string>();
	for (const [url] of text.matchAll(new RegExp(`https?://[^\\s()<>"'\\]]+/uploads/${ID}`, "g"))) {
		const u = URL.canParse(url) ? new URL(url) : null;
		const [, of = "", id = ""] = PATH.exec(u?.pathname ?? "") ?? [];
		if (u?.origin === origin && id && of.toLowerCase() === repo.toLowerCase()) found.set(id, url);
	}
	return [...found].map(([id, url]) => ({ id, url }));
}

/** The image type `bytes` start as, whatever the sender called it, or null. */
export function imageType(bytes: Uint8Array): (typeof IMAGE_TYPES)[number] | null {
	const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
	if (text(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
	if (text(0, 3) === "\xff\xd8\xff") return "image/jpeg";
	if (["GIF87a", "GIF89a"].includes(text(0, 6))) return "image/gif";
	if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
	return null;
}

/** The body's bytes, or a 413 as soon as it passes `max`. */
async function bytesOf(request: Request, max: number): Promise<Uint8Array> {
	const tooLarge = () => new StatusError(413, `An image can be at most ${max / 1024 / 1024} MB.`);
	if (Number(request.headers.get("content-length") ?? 0) > max) throw tooLarge();
	const parts: Uint8Array[] = [];
	let size = 0;
	const reader = request.body?.getReader();
	for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
		size += next.value.byteLength;
		if (size > max) {
			await reader?.cancel();
			throw tooLarge();
		}
		parts.push(next.value);
	}
	const all = new Uint8Array(size);
	let at = 0;
	for (const p of parts) {
		all.set(p, at);
		at += p.byteLength;
	}
	return all;
}

async function store(request: Request, env: Env, access: UserAccess, repo: string, now: number): Promise<Response> {
	const bucket = env.TRACES;
	if (!bucket) throw new StatusError(501, "This relay has no storage for images.");
	const bytes = await bytesOf(request, MAX_IMAGE_BYTES);
	const type = imageType(bytes);
	if (!type) throw new StatusError(415, "Only PNG, JPEG, GIF and WebP images can be added.");
	const row: UploadRow = { id: crypto.randomUUID(), repo: repo.toLowerCase(), issue: null, type, bytes: bytes.length, created_by: access.login, created_at: now };
	await addUpload(access, env.DB, row);
	try {
		await bucket.put(keyOf(row), bytes, { httpMetadata: { contentType: type } });
	} catch (e) {
		await deleteUploads(access, env.DB, [row.id]).catch(() => {}); // the next prune gets it
		throw e;
	}
	return json({ id: row.id, url: `${new URL(request.url).origin}/api/repos/${repo}/uploads/${row.id}` });
}

/** The image `id` of `repo`, when `access` sees it. */
async function image(env: Env, access: Access, repo: string, id: string): Promise<Response> {
	const row = await findUpload(access, env.DB, repo, id);
	const object = row && (await env.TRACES?.get(keyOf(row)));
	if (!object) throw new StatusError(404, "This image isn't stored.");
	return new Response(object.body, {
		headers: {
			"Content-Type": row.type,
			"Cache-Control": "private, max-age=3600",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; sandbox",
		},
	});
}

/** The image an address in a task's text names, for a run of its repository. */
export async function uploadAt(env: Env, access: Access, repo: string, url: string): Promise<Response> {
	const [, of = "", id = ""] = PATH.exec(URL.canParse(url) ? new URL(url).pathname : "") ?? [];
	if (!id || of.toLowerCase() !== repo.toLowerCase()) throw new StatusError(400, "only this repository's images are fetched");
	return image(env, access, repo, id);
}

/** The response for `uploads[/:id]` in `repo`, or null for any other path. */
export async function uploadsApi(request: Request, env: Env, access: UserAccess, repo: string, parts: string[], now: number = Date.now()): Promise<Response | null> {
	const [route, id] = parts;
	if (route !== "uploads" || parts.length > 2) return null;
	if (id !== undefined) return request.method === "GET" ? image(env, access, repo, id) : null;
	if (request.method === "GET") return json({ enabled: Boolean(env.TRACES), maxBytes: MAX_IMAGE_BYTES, types: IMAGE_TYPES });
	return request.method === "POST" ? store(request, env, access, repo, now) : null;
}

/** Deletes expired images, from R2 first, then D1; returns how many. Without the bucket their rows stay, since nothing else leads to the objects. */
export async function pruneUploads(env: Env, access: Access, now: number): Promise<number> {
	if (!env.TRACES) return 0;
	const before = expiry(days(env.UPLOAD_RETENTION_DAYS, DEFAULT_KEEP_DAYS), now);
	const old = await expiredUploads(access, env.DB, now - UNUSED_MS, before, PRUNE_LIMIT);
	if (!old.length) return 0;
	await env.TRACES.delete(old.map(keyOf));
	await deleteUploads(access, env.DB, old.map((u) => u.id));
	return old.length;
}
