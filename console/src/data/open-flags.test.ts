import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { openFlagsQuery } from "./open-flags.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

test("the badge counts the rows its link shows, in the scope asked, and pauses while the tab is hidden", async () => {
	const asked: string[] = [];
	globalThis.fetch = async (input) => {
		asked.push(String(input));
		return Response.json({ data: [{ id: "a" }, { id: "b" }], meta: {}, nextCursor: null, prevCursor: null });
	};
	const client = new QueryClient();
	for (const scope of [null, "Jopgood/feanor"]) {
		const { select, ...options } = openFlagsQuery(scope);
		assert.equal(select?.(await client.fetchQuery(options)), 2);
		assert.equal(options.refetchIntervalInBackground, false);
	}
	assert.deepEqual(asked, ["/api/activity?flag=open&_meta=false&size=200", "/api/activity?flag=open&_meta=false&size=200&repo=Jopgood%2Ffeanor"]);
	client.clear();
});
