import assert from "node:assert/strict";
import { test } from "node:test";
import { signInUrl } from "./session.ts";

test("a 401 signs in and returns to the same address, path and query included", () => {
	assert.equal(signInUrl({ pathname: "/", search: "", hash: "" }), "/console/auth/start?next=%2F");
	assert.equal(
		signInUrl({ pathname: "/r/o/n/activity", search: "?level=error", hash: "" }),
		"/console/auth/start?next=%2Fr%2Fo%2Fn%2Factivity%3Flevel%3Derror",
	);
	// An old hash address that hasn't been rewritten yet keeps its hash.
	assert.equal(
		signInUrl({ pathname: "/", search: "?q=1", hash: "#/Jopgood/feanor/tasks" }),
		"/console/auth/start?next=%2F%3Fq%3D1%23%2FJopgood%2Ffeanor%2Ftasks",
	);
});
