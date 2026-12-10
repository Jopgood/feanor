import assert from "node:assert/strict";
import { test } from "node:test";
import sodium from "libsodium-wrappers";
import { sealSecret, sealedSecret } from "./seal.ts";

const VALUE = "sk-ant-oat01-fixture-value-that-must-never-leave-the-browser";

async function keyPair() {
	await sodium.ready;
	const k = sodium.crypto_box_keypair();
	return { ...k, b64: sodium.to_base64(k.publicKey, sodium.base64_variants.ORIGINAL) };
}

const open = (sealed: string, k: { publicKey: Uint8Array; privateKey: Uint8Array }) =>
	sodium.to_string(sodium.crypto_box_seal_open(sodium.from_base64(sealed, sodium.base64_variants.ORIGINAL), k.publicKey, k.privateKey));

test("a sealed value opens with the key pair's private key, and differs from the input", async () => {
	const k = await keyPair();
	const sealed = await sealSecret(k.b64, VALUE);
	assert.notEqual(sealed, VALUE);
	assert.ok(!sealed.includes(VALUE));
	// The sealed box adds 48 bytes (an ephemeral public key and a MAC); the relay checks for them.
	assert.equal(sodium.from_base64(sealed, sodium.base64_variants.ORIGINAL).length, VALUE.length + 48);
	assert.equal(open(sealed, k), VALUE);
	// Each seal uses a new ephemeral key.
	assert.notEqual(await sealSecret(k.b64, VALUE), sealed);
});

test("the request body the client builds has only name, encrypted_value and key_id, and no plain value", async () => {
	const k = await keyPair();
	const body = await sealedSecret("CLAUDE_CODE_OAUTH_TOKEN", VALUE, { key: k.b64, key_id: "kid-1" });
	assert.deepEqual(Object.keys(body).sort(), ["encrypted_value", "key_id", "name"]);
	assert.equal(body.name, "CLAUDE_CODE_OAUTH_TOKEN");
	assert.equal(body.key_id, "kid-1");
	const sent = JSON.stringify(body);
	assert.ok(!sent.includes(VALUE), "the body carries the plain value");
	assert.ok(!sent.includes(Buffer.from(VALUE).toString("base64")), "the body carries the value in base64");
	assert.equal(open(body.encrypted_value, k), VALUE);
});

test("an empty value isn't sealed", async () => {
	const k = await keyPair();
	await assert.rejects(sealedSecret("ANTHROPIC_API_KEY", "  ", { key: k.b64, key_id: "kid-1" }), /Paste/);
});
