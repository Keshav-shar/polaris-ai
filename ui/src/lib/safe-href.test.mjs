// Run: npm --prefix ui test (Node's own test runner; ui/ has no test framework, C67).
import assert from "node:assert/strict";
import { test } from "node:test";
import { safeHref } from "./safe-href.ts";

test("keeps http and https links", () => {
  assert.equal(safeHref("https://en.wikipedia.org/wiki/Photosynthesis"), "https://en.wikipedia.org/wiki/Photosynthesis");
  assert.equal(safeHref("http://doi.org/10.1/x"), "http://doi.org/10.1/x");
});

test("refuses every other scheme, in any case or disguise", () => {
  for (const value of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,<b>x</b>",
    "file:///etc/passwd", "vbscript:x", "//evil.test/x", "/relative", "not a url", ""]) {
    assert.equal(safeHref(value), undefined, value);
  }
});
