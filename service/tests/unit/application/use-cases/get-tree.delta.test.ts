import { describe, expect, it } from "vitest";
import { childConstructMessage, rootConstructMessage } from "../../../../src/application/tree/messages";
import { createGetTree } from "../../../../src/application/use-cases/get-tree.use-case";
import { createEstimateBuild } from "../../../../src/application/use-cases/estimate-build.use-case";
import { TREE_DELTA } from "../../../../src/config/constants";
import { TreeDeltaResponse, TreeResponse } from "../../../../src/domain/schemas/api.schema";
import { createMemoryRunRepository } from "../../../../src/infrastructure/memory/memory-run.repository";
import { createMemoryRunStateStore } from "../../../../src/infrastructure/memory/memory-run-state.store";
import { createMemoryTreeRepository } from "../../../../src/infrastructure/memory/memory-tree.repository";

const runId = "22222222-2222-4222-8222-222222222222";

// A building run with a root and two pending children, on a clock the test moves.
async function setup(runState = true) {
  let now = Date.parse("2026-11-10T00:00:00.000Z");
  const clock = { now: () => now, advance: (ms: number) => (now += ms) };
  const treeRepo = createMemoryTreeRepository({ now: clock.now });
  const runRepo = createMemoryRunRepository();
  await runRepo.create({ runId, topic: "photosynthesis", maxDepth: 2, status: "constructing" });
  const root = rootConstructMessage(runId, { topic: "photosynthesis", maxDepth: 2, request: "teach me" });
  await treeRepo.upsertNode(root, "how plants make food");
  const kids = ["light reactions", "calvin cycle"].map((topic) => childConstructMessage(root, "how plants make food", { topic, brief: `${topic} brief` }));
  await treeRepo.upsertPending(kids);
  const getTree = createGetTree({ runRepo, treeRepo, ...(runState ? { runState: createMemoryRunStateStore() } : {}) });
  return { clock, treeRepo, runRepo, root, kids, getTree };
}

describe("tree deltas (Phase 10.11)", () => {
  it("a full read of a building run hands out a cursor; a finished run's does not", async () => {
    const { getTree, runRepo } = await setup();
    const full = TreeResponse.parse(await getTree.execute(runId));
    expect(full.cursor).toBe("2026-11-10T00:00:00.000Z");
    await runRepo.setStatus(runId, "done");
    expect((await getTree.execute(runId)).cursor).toBeUndefined();
  });

  it("?since returns only rows changed after the cursor (minus the overlap), merged by id on the client", async () => {
    const { getTree, treeRepo, clock, kids } = await setup();
    const { cursor } = await getTree.execute(runId);
    clock.advance(TREE_DELTA.OVERLAP_MS + 1_000);
    const quiet = TreeDeltaResponse.parse(await getTree.executeSince(runId, cursor ?? "", undefined));
    const again = TreeDeltaResponse.parse(await getTree.executeSince(runId, cursor ?? "", undefined));
    // Nothing changed: the SAME cursor and the same body (only the overlap's rows), so the next poll is the same URL
    // with the same ETag -> 304.
    expect(quiet.cursor).toBe(cursor);
    expect(again).toEqual(quiet);

    await treeRepo.setArticleStatus(kids[0]?.nodeId ?? "", "done");
    const delta = TreeDeltaResponse.parse(await getTree.executeSince(runId, quiet.cursor, undefined));
    const changedKid = delta.changed.find((n) => n.id === kids[0]?.nodeId);
    expect(changedKid).toMatchObject({ parentId: kids[0]?.parentId, articleStatus: "done", brief: "light reactions brief" });
    expect(Date.parse(delta.cursor)).toBeGreaterThan(Date.parse(quiet.cursor));
    // From the new cursor on, the old rows are outside the overlap: only the node that changed is sent.
    clock.advance(1_000);
    const next = TreeDeltaResponse.parse(await getTree.executeSince(runId, delta.cursor, undefined));
    expect(next.changed.map((n) => n.id)).toEqual([kids[0]?.nodeId]);
  });

  it("re-reads OVERLAP_MS before the cursor, so a write stamped just before it is not missed", async () => {
    const { getTree, treeRepo, clock, kids } = await setup();
    const { cursor } = await getTree.execute(runId);
    // A write that committed AFTER that read but carries an earlier stamp than the cursor.
    clock.advance(-1);
    await treeRepo.setStatus(kids[1]?.nodeId ?? "", "done");
    const delta = TreeDeltaResponse.parse(await getTree.executeSince(runId, cursor ?? "", undefined));
    expect(delta.changed.map((n) => n.id)).toContain(kids[1]?.nodeId);
  });

  it("a redelivered upsert that changes nothing does not count as a change", async () => {
    const { getTree, treeRepo, clock, kids } = await setup();
    clock.advance(TREE_DELTA.OVERLAP_MS + 1_000);
    await treeRepo.setStatus(kids[0]?.nodeId ?? "", "done");
    const { cursor } = await getTree.execute(runId);
    clock.advance(TREE_DELTA.OVERLAP_MS + 1_000);
    await treeRepo.upsertPending(kids);
    await treeRepo.setArticleStatus("not-a-node", "done");
    const delta = TreeDeltaResponse.parse(await getTree.executeSince(runId, cursor ?? "", undefined));
    // Only the node that really changed (inside the overlap); the re-upserted siblings kept their old stamps.
    expect(delta.changed.map((n) => n.id)).toEqual([kids[0]?.nodeId]);
    expect(delta.cursor).toBe(cursor);
  });

  it("a finished run ignores ?since and answers in full, so the last poll carries the final statuses", async () => {
    const { getTree, runRepo } = await setup();
    const { cursor } = await getTree.execute(runId);
    await runRepo.setStatus(runId, "halted");
    const response = await getTree.executeSince(runId, cursor ?? "", undefined);
    const full = TreeResponse.parse(response);
    expect(full.tree?.children.every((c) => c.status === "blocked")).toBe(true);
  });

  it("without live counters (Express under sqs) the stats still come from the rows", async () => {
    const { getTree, treeRepo, kids, root } = await setup(false);
    await treeRepo.setStatus(root.nodeId, "done");
    await treeRepo.setStatus(kids[0]?.nodeId ?? "", "done");
    const { cursor } = await getTree.execute(runId);
    const delta = TreeDeltaResponse.parse(await getTree.executeSince(runId, cursor ?? "", undefined));
    expect(delta.stats.nodesDone).toBe(2);
  });
});

describe("build estimate (Phase 10.11)", () => {
  it("prices a depth with the kickoff's own arithmetic, capped by MAX_NODES_PER_RUN", () => {
    const estimate = createEstimateBuild({ maxNodesPerRun: 500 });
    expect(estimate.execute(1)).toMatchObject({ maxDepth: 1, nodes: 6, expandCalls: 1, writerCalls: 6 });
    const deep = estimate.execute(6);
    expect(deep.nodes).toBe(500);
    expect(deep.minutes.low).toBeLessThanOrEqual(deep.minutes.high);
    expect(estimate.execute().maxDepth).toBe(3);
  });
});
