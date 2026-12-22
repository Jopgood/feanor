// Seals the Claude secret in the browser (specs/add-a-project.md, behavior 7): GitHub's public key
// for the repository, libsodium's sealed box (`crypto_box_seal`), base64 out. The plain value
// enters this file and nothing else: `src/data/projects.ts` only ever sends the body `sealedSecret` returns.
// libsodium is loaded on first use, so only the Add a project page downloads it.

export const SECRET_NAMES = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

/** `GET /api/projects/:owner/:repo/secret-key`: the repository's Actions public key. */
export interface PublicKey {
	key: string;
	key_id: string;
}

/** `PUT /api/projects/:owner/:repo/secret`: these three fields and no others. */
export interface SealedSecret {
	name: SecretName;
	encrypted_value: string;
	key_id: string;
}

const sodium = async () => {
	const { default: s } = await import("libsodium-wrappers");
	await s.ready;
	return s;
};

/** `value` sealed to `publicKeyB64` (GitHub's base64 key), as base64. */
export async function sealSecret(publicKeyB64: string, value: string): Promise<string> {
	const s = await sodium();
	const key = s.from_base64(publicKeyB64, s.base64_variants.ORIGINAL);
	return s.to_base64(s.crypto_box_seal(s.from_string(value), key), s.base64_variants.ORIGINAL);
}

/** The request body for the secret route: the sealed value, never the plain one. */
export async function sealedSecret(name: SecretName, value: string, key: PublicKey): Promise<SealedSecret> {
	if (!value.trim()) throw new Error("Paste the secret's value first.");
	return { name, encrypted_value: await sealSecret(key.key, value), key_id: key.key_id };
}
