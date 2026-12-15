import type { FlatTreeNode, TreeNode } from "./contract";

// The client side of tree deltas (Phase 10.11). A poll answers either the whole nested tree or only the nodes that
// changed; the page keeps one flat map, merges either into it by id, and nests it again for the views. Pure, so it is
// tested without a browser (tree-merge.test.mjs).
export type FlatTree = ReadonlyMap<string, FlatTreeNode>;

// Insertion order is kept, which is the order siblings are shown in: a full read arrives in sibling order, and a
// delta only appends nodes the map has not seen.
export function flattenFull(tree: TreeNode | null): FlatTree {
  const out = new Map<string, FlatTreeNode>();
  const walk = (node: TreeNode, parentId: string | null): void => {
    const { children, ...rest } = node;
    out.set(node.id, { ...rest, parentId });
    for (const child of children) walk(child, node.id);
  };
  if (tree !== null) walk(tree, null);
  return out;
}

// Replaces known nodes in place and appends new ones. The server re-sends a few nodes inside its overlap window, so a
// repeat is expected and harmless; an optional field the server stopped sending is dropped with it.
export function mergeChanged(current: FlatTree, changed: readonly FlatTreeNode[]): FlatTree {
  if (changed.length === 0) return current;
  const out = new Map(current);
  for (const node of changed) out.set(node.id, node);
  return out;
}

// Nested again. A node whose parent is not (yet) known is left out until it is, rather than shown as a second root.
export function nest(flat: FlatTree): TreeNode | null {
  const children = new Map<string | null, FlatTreeNode[]>();
  for (const node of flat.values()) {
    const siblings = children.get(node.parentId);
    if (siblings === undefined) children.set(node.parentId, [node]);
    else siblings.push(node);
  }
  const root = children.get(null)?.[0];
  if (root === undefined) return null;
  const build = (node: FlatTreeNode): TreeNode => {
    const { parentId: _parentId, ...rest } = node;
    return { ...rest, children: (children.get(node.id) ?? []).map(build) };
  };
  return build(root);
}
