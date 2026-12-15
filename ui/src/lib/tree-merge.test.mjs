// Run: npm --prefix ui test
import assert from "node:assert/strict";
import { test } from "node:test";
import { flattenFull, mergeChanged, nest } from "./tree-merge.ts";

const node = (id, depth, children = [], extra = {}) => ({ id, topic: id, depth, brief: "", status: "pending", children, ...extra });
const full = node("root", 0, [node("a", 1, [node("a1", 2)]), node("b", 1)]);

test("a full tree survives flatten -> nest unchanged, sibling order included", () => {
  assert.deepEqual(nest(flattenFull(full)), full);
  assert.equal(nest(flattenFull(null)), null);
});

test("a delta replaces known nodes in place and appends new ones under their parent", () => {
  const flat = flattenFull(full);
  const merged = mergeChanged(flat, [
    { id: "a", parentId: "root", topic: "a", depth: 1, brief: "", status: "done", articleStatus: "done" },
    { id: "b1", parentId: "b", topic: "b1", depth: 2, brief: "x", status: "pending" },
  ]);
  const tree = nest(merged);
  assert.deepEqual(tree.children.map((c) => c.id), ["a", "b"]);
  assert.equal(tree.children[0].articleStatus, "done");
  assert.deepEqual(tree.children[0].children.map((c) => c.id), ["a1"]);
  assert.deepEqual(tree.children[1].children.map((c) => c.id), ["b1"]);
});

test("a repeated node (the server's overlap) changes nothing; an empty delta keeps the same map", () => {
  const flat = flattenFull(full);
  assert.equal(mergeChanged(flat, []), flat);
  const again = mergeChanged(flat, [{ id: "b", parentId: "root", topic: "b", depth: 1, brief: "", status: "pending" }]);
  assert.deepEqual(nest(again), full);
});

test("a node whose parent is unknown waits instead of becoming a second root", () => {
  const merged = mergeChanged(flattenFull(full), [{ id: "orphan", parentId: "nope", topic: "o", depth: 3, brief: "", status: "pending" }]);
  assert.deepEqual(nest(merged), full);
});
