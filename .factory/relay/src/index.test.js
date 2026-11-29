import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import relay, { linearWants, verifyLinear } from "./index.js";

test("verifyLinear checks the HMAC and the timestamp", () => {
	const now = 1_800_000_000_000;
	const body = JSON.stringify({ type: "Comment", webhookTimestamp: now });
	const sig = createHmac("sha256", "s3cret").update(body).digest("hex");
	assert.equal(verifyLinear("s3cret", sig, body, now + 1000), true);
	assert.equal(verifyLinear("wrong", sig, body, now), false);
	assert.equal(verifyLinear("s3cret", sig, body, now + 120_000), false);
	assert.equal(verifyLinear("s3cret", null, body, now), false);
});

test("linearWants pokes for human comments and factory-labelled issues", () => {
	const comment = (body) => ({
		type: "Comment",
		action: "create",
		data: { body },
	});
	assert.equal(linearWants(comment("@factory why?")), true);
	assert.equal(linearWants(comment("**Feanor · spec**\n\nhi")), false);
	const issue = (labels) => ({
		type: "Issue",
		action: "update",
		data: { labels },
	});
	assert.equal(linearWants(issue([{ name: "factory" }])), true);
	assert.equal(linearWants(issue([{ name: "Bug" }])), false);
	assert.equal(
		linearWants({ type: "Issue", action: "remove", data: {} }),
		false,
	);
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

test("the cron sends linear-poll", async (t) => {
	const calls = [];
	t.mock.method(globalThis, "fetch", async (url, init) => {
		calls.push({ url, body: JSON.parse(init.body) });
		return new Response(null, { status: 204 });
	});
	await relay.scheduled({}, { GITHUB_REPO: "o/r", GITHUB_TOKEN: "t" });
	assert.deepEqual(calls, [
		{
			url: "https://api.github.com/repos/o/r/dispatches",
			body: { event_type: "linear-poll", client_payload: {} },
		},
	]);
});
