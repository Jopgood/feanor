import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import relay, { verifyLinear } from "./index.js";

test("verifyLinear checks the HMAC and the timestamp", () => {
	const now = 1_800_000_000_000;
	const body = JSON.stringify({ type: "Comment", webhookTimestamp: now });
	const sig = createHmac("sha256", "s3cret").update(body).digest("hex");
	assert.equal(verifyLinear("s3cret", sig, body, now + 1000), true);
	assert.equal(verifyLinear("wrong", sig, body, now), false);
	assert.equal(verifyLinear("s3cret", sig, body, now + 120_000), false);
	assert.equal(verifyLinear("s3cret", null, body, now), false);
});

test("verifyStandard checks a Standard Webhooks signature", async () => {
	const { verifyStandard } = await import("./index.js");
	const secret = `whsec_${Buffer.from("k3y").toString("base64")}`;
	const sig = createHmac("sha256", "k3y").update("id1.1800000000.{}").digest("base64");
	const now = 1_800_000_000_000;
	assert.equal(verifyStandard(secret, "id1", "1800000000", `v1,${sig}`, "{}", now), true);
	assert.equal(verifyStandard(secret, "id1", "1800000000", "v1,bad", "{}", now), false);
	assert.equal(verifyStandard(secret, "id1", "1800000000", `v1,${sig}`, "{}", now + 600_000), false);
});
