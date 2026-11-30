// AES-GCM encryption for tokens at rest in D1, keyed by a Worker secret.
const enc = new TextEncoder();
const b64 = (u8) => Buffer.from(u8).toString("base64");

async function key(secret) {
	if (!secret) throw new Error("TOKEN_ENCRYPTION_KEY is not set");
	return crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", enc.encode(secret)), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encrypt(secret, text) {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(secret), enc.encode(text));
	return `${b64(iv)}.${b64(new Uint8Array(ct))}`;
}

export async function decrypt(secret, value) {
	const [iv, ct] = value.split(".").map((s) => Buffer.from(s, "base64"));
	const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await key(secret), ct);
	return new TextDecoder().decode(pt);
}
