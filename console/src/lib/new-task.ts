// The text side of New task's images: a placeholder where the image goes while it uploads, then its
// markdown. Kept apart from the form so Node tests reach it.
import type { UploadLimits } from "@/data/new-task";

/** A file's name as an image's alternative text: no brackets or line breaks, which would end it. */
const altText = (name: string): string => name.replace(/\.[a-z0-9]+$/i, "").replace(/[\s[\]\\]+/g, " ").trim() || "image";

export const placeholder = (name: string, n: number): string => `![Uploading ${altText(name)} (${n})…]()`;
export const imageMarkdown = (name: string, url: string): string => `![${altText(name)}](${url})`;

/** `text` with `snippet` at `at`, on lines of its own. */
export function insertBlock(text: string, at: number, snippet: string): string {
	const before = text.slice(0, at);
	const after = text.slice(at);
	const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
	const trail = after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
	return `${before}${lead}${snippet}${trail}${after}`;
}

/** `text` with a placeholder replaced by the image, or taken out when the upload failed. Edited away, the image goes at the end. */
export function settle(text: string, holder: string, image: string | null): string {
	if (text.includes(holder)) return text.replace(holder, () => image ?? "");
	return image === null ? text : insertBlock(text, text.length, image);
}

/** Why a file can't be added, or null. The relay checks again, by the file's own bytes. */
export function refusal(file: { name: string; type: string; size: number }, limits: UploadLimits): string | null {
	if (!limits.types.includes(file.type)) return `${file.name || "This file"} isn't a PNG, JPEG, GIF or WebP image.`;
	if (file.size > limits.maxBytes) return `${file.name || "This image"} is larger than ${Math.round(limits.maxBytes / 1024 / 1024)} MB.`;
	return null;
}
