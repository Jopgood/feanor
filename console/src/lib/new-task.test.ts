import assert from "node:assert/strict";
import { test } from "node:test";
import { imageMarkdown, insertBlock, placeholder, refusal, settle } from "./new-task.ts";

test("an image goes where the cursor was, on lines of its own", () => {
	assert.equal(insertBlock("", 0, "X"), "X\n\n");
	assert.equal(insertBlock("one two", 3, "X"), "one\n\nX\n\n two");
	assert.equal(insertBlock("one\n\ntwo", 5, "X"), "one\n\nX\n\ntwo");
	assert.equal(insertBlock("one\ntwo", 3, "X"), "one\n\nX\n\ntwo");
});

test("its placeholder becomes the image, or goes when the upload fails", () => {
	const holder = placeholder("shot [1].png", 2);
	assert.equal(holder, "![Uploading shot 1 (2)…]()");
	const text = insertBlock("Look:", 5, holder);
	const image = imageMarkdown("shot [1].png", "https://c/$&/1");
	assert.equal(image, "![shot 1](https://c/$&/1)");
	assert.equal(settle(text, holder, image), `Look:\n\n${image}\n\n`);
	assert.equal(settle(text, holder, null), "Look:\n\n\n\n");
	assert.equal(settle("Look:", holder, image), `Look:\n\n${image}\n\n`, "the placeholder was deleted meanwhile");
	assert.equal(settle("Look:", holder, null), "Look:");
	assert.equal(imageMarkdown(".png", "u"), "![image](u)");
});

test("other files and too large images are refused before they are sent", () => {
	const limits = { enabled: true, maxBytes: 10 * 1024 * 1024, types: ["image/png"] };
	assert.equal(refusal({ name: "a.png", type: "image/png", size: 5 }, limits), null);
	assert.match(refusal({ name: "a.svg", type: "image/svg+xml", size: 5 }, limits) ?? "", /a\.svg isn't/);
	assert.match(refusal({ name: "a.png", type: "image/png", size: 11 * 1024 * 1024 }, limits) ?? "", /larger than 10 MB/);
});
