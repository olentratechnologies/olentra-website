import test from "node:test";
import assert from "node:assert/strict";
import { canEmbedPdf } from "../src/lib/intern/pdf-preview.mjs";

const pointer = (coarse) => () => ({ matches: coarse });

test("desktop browsers with a PDF viewer keep the embedded view", () => {
  assert.equal(canEmbedPdf({ pdfViewerEnabled: true }, pointer(false)), true);
  assert.equal(canEmbedPdf({}, undefined), true);
});

test("phones get the pages drawn in place", () => {
  // Android Chrome: no built-in viewer inside a page.
  assert.equal(canEmbedPdf({ pdfViewerEnabled: false }, pointer(false)), false);
  // iOS reports a viewer but shows only the first page; touch screens draw the pages instead.
  assert.equal(canEmbedPdf({ pdfViewerEnabled: true }, pointer(true)), false);
  assert.equal(canEmbedPdf({ pdfViewerEnabled: true }, () => { throw new Error("no media"); }), true);
});
