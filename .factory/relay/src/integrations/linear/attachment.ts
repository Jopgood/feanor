// A file uploaded to Linear, fetched with the workspace's app token for the runner. Read-only, for
// the workspace the calling repository is linked to.
import { StatusError } from "../../errors.ts";
import { errorData, logIn } from "../../log.ts";
import type { CallContext, Origin } from "../../types/integration.ts";
import { linkedConfigs } from "./config.ts";

const UPLOADS = "https://uploads.linear.app/";
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** The Linear upload URLs in `texts`, once each. */
export const uploadsIn = (...texts: string[]): string[] => [...new Set(texts.flatMap((t) => t.match(/https:\/\/uploads\.linear\.app\/[^\s)<>"'\]]+/g) ?? []))];

export async function attachment({ env, access, scope }: CallContext, origin: Origin, url: string): Promise<Response> {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		throw new StatusError(400, "bad request");
	}
	if (!url.startsWith(UPLOADS) || u.origin !== "https://uploads.linear.app" || u.username || u.password)
		throw new StatusError(400, "only Linear upload URLs are fetched");
	const [first, ...others] = await linkedConfigs(env, access, origin);
	if (!first) throw new StatusError(403, "repository is not linked to a Linear workspace");
	const get = (token: string) => fetch(u, { headers: { Authorization: `Bearer ${token}` } });
	let r: Response;
	try {
		r = await get(first.appToken);
		// The address doesn't say which workspace holds the file, so each connected one is asked.
		for (const cfg of others) {
			if (r.ok) break;
			await r.body?.cancel();
			r = await get(cfg.appToken);
		}
	} catch (e) {
		logIn(env, scope, { kind: "error", level: "error", outcome: "failed", message: "Couldn't fetch a Linear attachment for the runner", data: errorData("runner attachment", e) });
		throw new StatusError(502, "linear fetch failed");
	}
	if (!r.ok) throw new StatusError(r.status === 404 ? 404 : 502, `linear returned ${r.status}`);
	const declared = Number(r.headers.get("content-length"));
	if (declared > MAX_ATTACHMENT_BYTES) {
		await r.body?.cancel();
		throw new StatusError(413, "attachment too large");
	}
	// Without a declared length, stop the stream once it passes the cap.
	let seen = 0;
	const cap = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, ctl) {
			seen += chunk.byteLength;
			if (seen > MAX_ATTACHMENT_BYTES) ctl.error(new Error("attachment too large"));
			else ctl.enqueue(chunk);
		},
	});
	return new Response(r.body?.pipeThrough(cap) ?? null, {
		headers: { "content-type": r.headers.get("content-type") ?? "application/octet-stream" },
	});
}
