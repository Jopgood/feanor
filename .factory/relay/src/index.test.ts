import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import relay, { verifyLinear } from "./index.ts";
import { testEnv } from "./testing.ts";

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
	const { verifyStandard } = await import("./index.ts");
	const secret = `whsec_${Buffer.from("k3y").toString("base64")}`;
	const sig = createHmac("sha256", "k3y").update("id1.1800000000.{}").digest("base64");
	const now = 1_800_000_000_000;
	assert.equal(verifyStandard(secret, "id1", "1800000000", `v1,${sig}`, "{}", now), true);
	assert.equal(verifyStandard(secret, "id1", "1800000000", "v1,bad", "{}", now), false);
	assert.equal(verifyStandard(secret, "id1", "1800000000", `v1,${sig}`, "{}", now + 600_000), false);
});

test("the console's static build is served only with a console session", async () => {
	const { consoleCookie } = await import("./console-auth.ts");
	const served: string[] = [];
	const assets = {
		fetch: async (r: Request) => (served.push(new URL(r.url).pathname), new Response("<html>console</html>")),
	};
	// The routes only call ASSETS.fetch(request), which the fake implements.
	const env = testEnv({ TOKEN_ENCRYPTION_KEY: "k", ASSETS: assets as unknown as Fetcher });
	const at = (path: string, cookie?: string | null, method = "GET") =>
		new Request(`https://relay.example${path}`, { method, headers: cookie ? { cookie } : {} });

	const out = await relay.fetch(at("/tasks?x=1"), env);
	assert.equal(out.status, 302);
	assert.equal(out.headers.get("location"), "/console/auth/start?next=%2Ftasks%3Fx%3D1");
	assert.deepEqual(served, []);

	const forged = await relay.fetch(at("/", "feanor_console=e30.bad"), env);
	assert.equal(forged.status, 302);

	const cookie = (await consoleCookie(env, { login: "james", id: 7, token: "ghu_x" })).split(";")[0];
	const page = await relay.fetch(at("/", cookie), env);
	assert.equal(await page.text(), "<html>console</html>");
	assert.deepEqual(served, ["/"]);

	// The Worker's own routes are never handed to the assets.
	const api = await relay.fetch(at("/api/me"), env);
	assert.equal(api.status, 401);
	const signedOut = await relay.fetch(at("/console/auth/signedout"), env);
	assert.match(await signedOut.text(), /signed out/);
	assert.equal((await relay.fetch(at("/nope", null, "POST"), env)).status, 404);
	assert.deepEqual(served, ["/"]);

	// The manifest and icons load without a session (browsers fetch them without cookies); nothing else does.
	for (const path of ["/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon.svg"])
		assert.equal((await relay.fetch(at(path), env)).status, 200, path);
	assert.deepEqual(served, ["/", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon.svg"]);
	for (const path of ["/icons/../index.html", "/icons/a/b.png", "/icons/x.html", "/manifest.webmanifest.js", "/index.html"])
		assert.equal((await relay.fetch(at(path), env)).status, 302, path);

	// The console's paths (specs/console-state.md) fall through to the assets: signed out, sign-in
	// comes back to the same path and query; signed in, the SPA fallback serves index.html.
	for (const path of ["/all", "/all/activity?level=error", "/add", "/add/o/n", "/r/o/n/activity?level=error&at=1-2", "/r/o/n/tasks/9"]) {
		const signedOut = await relay.fetch(at(path), env);
		assert.equal(signedOut.status, 302, path);
		assert.equal(signedOut.headers.get("location"), `/console/auth/start?next=${encodeURIComponent(path)}`, path);
		assert.equal(await (await relay.fetch(at(path, cookie), env)).text(), "<html>console</html>", path);
	}
	assert.deepEqual(served.slice(4), ["/all", "/all/activity", "/add", "/add/o/n", "/r/o/n/activity", "/r/o/n/tasks/9"]);

	// Without the binding (no console build), GET still answers.
	assert.equal(await (await relay.fetch(at("/"), testEnv())).text(), "ok");
});
