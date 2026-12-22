import assert from "node:assert/strict";
import { test } from "node:test";
import { formatQuery } from "./activity-query.ts";
import { oldestFirstPagination } from "./activity-timeline.ts";
import { field } from "./store/schema/field.ts";

const page = (nextCursor: number | null) => ({ data: [], meta: { totalRowCount: 0, filterRowCount: 0, chartData: [], facets: {} }, prevCursor: 5, nextCursor });

test("a timeline starts at the first row and pages forward, never back", () => {
	const p = oldestFirstPagination();
	const first = p.getInitialPageParam({});
	assert.deepEqual(first, { cursor: null });
	assert.deepEqual(p.getNextPageParam(page(1_765_700_000_000), first), { cursor: 1_765_700_000_000 });
	assert.equal(p.getNextPageParam(page(null), first), null);
	assert.equal(p.getPreviousPageParam(page(1), first), null);
});

test("the first request has no cursor, and the next one reads on from it, oldest first", () => {
	const p = oldestFirstPagination();
	const schema = { issue: field.number(), sort: field.sort(), cursor: field.timestamp(), direction: field.stringLiteral(["prev", "next"]) };
	const search = { issue: 8, sort: { id: "at", desc: false } };
	assert.equal(formatQuery(schema, p.applyPageParam(search, { cursor: null })), "issue=8&sort=at.asc&direction=next");
	assert.equal(formatQuery(schema, p.applyPageParam(search, { cursor: 1_765_700_000_000 })), "issue=8&sort=at.asc&cursor=1765700000000&direction=next");
});
