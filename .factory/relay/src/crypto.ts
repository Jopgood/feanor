// AES-GCM encryption for tokens at rest in D1, keyed by a Worker secret.
const enc = new TextEncoder();
const b64 = (u8: Uint8Array) => Buffer.from(u8).toString("base64");

async function key(secret: string | undefined): Promise<CryptoKey> {
	if (!secret) throw new Error("TOKEN_ENCRYPTION_KEY is not set");
	return crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", enc.encode(secret)), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encrypt(secret: string | undefined, text: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(secret), enc.encode(text));
	return `${b64(iv)}.${b64(new Uint8Array(ct))}`;
}

export async function decrypt(secret: string | undefined, value: string): Promise<string> {
	const [iv = "", ct = ""] = value.split(".");
	const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(iv, "base64") }, await key(secret), Buffer.from(ct, "base64"));
	return new TextDecoder().decode(pt);
}
