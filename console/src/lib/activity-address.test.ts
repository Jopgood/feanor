// The Activity view's filters in the address (specs/console-state.md, behaviors 11, 13 and 15):
// the upstream data-table-nuqs adapter, as views/Activity.tsx configures it, rendered under nuqs's
// testing adapter in happy-dom.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

// React's DOM renderer needs a document before it loads.
const window = new Window({ url: "http://localhost/all/activity" });
Object.assign(globalThis, { window, document: window.document, location: window.location, history: window.history, IS_REACT_ACT_ENVIRONMENT: true });

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { NuqsTestingAdapter } = await import("nuqs/adapters/testing");
const { addressFields } = await import("./activity-query.ts");
const { useNuqsAdapter } = await import("./store/adapters/nuqs/index.ts");
const { field } = await import("./store/schema/field.ts");
import type { UrlUpdateEvent } from "nuqs/adapters/testing";
import type { StoreAdapter } from "./store/adapter/types.ts";

// The filter state's shape, one field per filter type, as generateFilterSchema builds it from
// activity-schema.ts (that file needs Vite, as the schema block renders cells).
const schema = {
	level: field.array(field.stringLiteral(["error", "warn", "info", "debug"])),
	kind: field.array(field.string()),
	issue: field.number(),
	external_ref: field.string(),
	at: field.array(field.timestamp()).delimiter("-"),
	sort: field.sort(),
	uuid: field.string(),
	live: field.boolean().default(false),
	cursor: field.timestamp(),
	direction: field.stringLiteral(["prev", "next"]),
};
const address = addressFields(schema);

type State = Record<string, unknown>;

/** Renders the adapter as the Activity view does, and returns it with the address updates it makes. */
async function render(searchParams = "") {
	const updates: UrlUpdateEvent[] = [];
	let adapter: StoreAdapter<State> | null = null;
	function Probe() {
		adapter = useNuqsAdapter<State>(address, { id: "activity", history: "replace" });
		return null;
	}
	const container = window.document.createElement("div");
	// happy-dom's element stands in for the DOM's; react-dom only calls the DOM API on it.
	const root = createRoot(container as unknown as Element);
	await act(async () => {
		root.render(createElement(NuqsTestingAdapter, { searchParams, hasMemory: true, onUrlUpdate: (e) => updates.push(e), children: createElement(Probe) }));
	});
	assert.ok(adapter);
	const store: StoreAdapter<State> = adapter;
	const set = async (partial: State) => {
		await act(async () => {
			store.setState(partial);
			await new Promise((r) => setTimeout(r, 100)); // past the adapter's 50 ms throttle
		});
	};
	return { updates, store, set, unmount: () => act(async () => root.unmount()) };
}

test("the address holds every filter, sort, the open row and live, never the page cursor", () => {
	assert.deepEqual(Object.keys(address), ["level", "kind", "issue", "external_ref", "at", "sort", "uuid", "live"]);
});

test("setting a filter writes the query, replacing the history entry", async () => {
	const { updates, set, unmount } = await render();
	await set({ level: ["error", "warn"] });
	assert.equal(updates.length, 1);
	assert.equal(updates[0].queryString, "?level=error,warn");
	assert.equal(updates[0].options.history, "replace");
	await set({ live: true });
	assert.equal(updates.at(-1)?.queryString, "?level=error,warn&live=true");
	assert.ok(updates.every((u) => u.options.history === "replace"));
	await unmount();
});

test("an empty input filter writes nothing, and live off is left out", async () => {
	const { updates, set, unmount } = await render("?level=error");
	await set({ external_ref: null, live: false });
	assert.ok(updates.every((u) => !u.searchParams.has("external_ref") && !u.searchParams.has("live")));
	await set({ external_ref: "" });
	assert.ok(updates.every((u) => !u.searchParams.has("external_ref")), updates.map((u) => u.queryString).join(" "));
	await unmount();
});

test("the page cursor is never written, nor read from the address", async () => {
	const { updates, set, unmount } = await render("?level=error");
	await set({ cursor: new Date(1_765_700_000_000), direction: "next", issue: 4 });
	assert.deepEqual(updates.map((u) => u.queryString), ["?level=error&issue=4"]);
	await unmount();

	const old = await render("?level=error&cursor=1765700000000&direction=next");
	assert.equal(old.store.getSnapshot().state.cursor, undefined);
	assert.equal(old.store.getSnapshot().state.direction, undefined);
	await old.unmount();
});

test("an address opens with its filters", async () => {
	const { store, unmount } = await render("?level=error&at=1700000000000-1700003600000&live=true");
	const { state } = store.getSnapshot();
	assert.deepEqual(state.level, ["error"]);
	assert.deepEqual(state.at, [new Date(1_700_000_000_000), new Date(1_700_003_600_000)]);
	assert.equal(state.live, true);
	await unmount();
});
