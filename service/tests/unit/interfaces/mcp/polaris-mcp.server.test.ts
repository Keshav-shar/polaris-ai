import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { createEstimateBuild } from "../../../../src/application/use-cases/estimate-build.use-case";
import { NodeNotFoundError } from "../../../../src/domain/errors/node-not-found.error";
import { UnauthenticatedError } from "../../../../src/domain/errors/unauthenticated.error";
import type { NodeResponse, TreeResponse } from "../../../../src/domain/schemas/api.schema";
import type { Caller } from "../../../../src/domain/schemas/caller.schema";
import { createPolarisMcpServer, type PolarisMcpDeps } from "../../../../src/interfaces/mcp/polaris-mcp.server";

const runId = "11111111-1111-4111-8111-111111111111";
const rootId = "22222222-2222-4222-8222-222222222222";
const leafId = "33333333-3333-4333-8333-333333333333";
const caller: Caller = { userId: "44444444-4444-4444-8444-444444444444" };

const tree: TreeResponse = {
  run: { runId, topic: "Photosynthesis", maxDepth: 1, status: "constructed" },
  tree: {
    id: rootId,
    topic: "Photosynthesis",
    depth: 0,
    brief: "How plants make food",
    status: "done",
    articleStatus: "done",
    children: [
      { id: leafId, topic: "Calvin cycle", depth: 1, brief: "Carbon fixation by Rubisco", status: "done", children: [] },
    ],
  },
  stats: { nodesDone: 2, nodesFailed: 0, nodesSkipped: 0, articlesDone: 1, articlesFailed: 0 },
};

const written: NodeResponse = {
  node: { id: rootId, runId, topic: "Photosynthesis", depth: 0, brief: "How plants make food", parent: null, children: [] },
  article: {
    nodeId: rootId,
    contentMd: "Plants turn light into sugar.",
    citations: [{ url: "https://en.wikipedia.org/wiki/Photosynthesis", claim: "light into sugar" }],
    credibilityVerified: true,
  },
  quiz: {
    nodeId: rootId,
    questions: [
      { question: "Q1?", options: ["a", "b"] },
      { question: "Q2?", options: ["a", "b"] },
      { question: "Q3?", options: ["a", "b"] },
    ],
  },
} as unknown as NodeResponse;

function deps(overrides: Partial<PolarisMcpDeps> = {}): PolarisMcpDeps & { calls: Record<string, unknown[]> } {
  const calls: Record<string, unknown[]> = {};
  const record = (name: string, args: unknown[]) => {
    calls[name] = args;
  };
  return {
    calls,
    startTreeBuild: () => ({ execute: async (...args) => (record("start", args), { runId }) }),
    getTree: () => ({ execute: async () => tree, executeSince: async () => tree }),
    getNode: () => ({ execute: async (id) => (id === leafId ? { ...written, article: null, quiz: null, node: { ...written.node, id: leafId, topic: "Calvin cycle" } } : written) }),
    listRuns: () => ({ execute: async (...args) => (record("list", args), { runs: [{ runId, topic: "Photosynthesis", maxDepth: 1, status: "done" }] }) }),
    boostArticle: () => ({ execute: async (...args) => (record("boost", args), { nodeId: leafId, status: "promoted" }) }),
    submitQuizAttempt: () => ({
      execute: async (...args) => (
        record("quiz", args),
        { correct: 2, total: 3, percent: 67, passed: true, recorded: true, results: [0, 1, 2].map((i) => ({ answerIndex: 0, chosenIndex: i % 2, correct: i % 2 === 0, explanation: `because ${i}` })) }
      ),
    }),
    recordProgress: () => ({ markRead: async (...args) => (record("read", args), { read: true, quizAttempts: 0 }) }),
    estimateBuild: () => createEstimateBuild({ maxNodesPerRun: 500 }),
    ...overrides,
  } as PolarisMcpDeps & { calls: Record<string, unknown[]> };
}

async function connect(d: PolarisMcpDeps, who: Caller | undefined = caller) {
  const server = createPolarisMcpServer(d, who, { uiOrigin: "https://polaris.example", version: "1.0.0", logger: { error: vi.fn() } });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
  return client;
}

const text = (result: Awaited<ReturnType<Client["callTool"]>>): string =>
  (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");

describe("Polaris MCP server (C157)", () => {
  it("lists the eight tools, reads marked read-only", async () => {
    const client = await connect(deps());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["build_learning_map", "find_lesson", "get_lesson", "get_map", "get_quiz", "list_maps", "mark_lesson_read", "submit_quiz_answers"],
    );
    expect(tools.find((t) => t.name === "get_map")?.annotations?.readOnlyHint).toBe(true);
  });

  it("build_learning_map starts a build AS THE CALLER and returns the runId, a link and an estimate", async () => {
    const d = deps();
    const client = await connect(d);
    const result = await client.callTool({ name: "build_learning_map", arguments: { prompt: "teach me photosynthesis", maxDepth: 1 } });
    expect(result.isError).toBeFalsy();
    expect(d.calls.start).toEqual(["teach me photosynthesis", { maxDepth: 1, caller }]);
    expect(result.structuredContent).toMatchObject({ runId, mapUrl: `https://polaris.example/tree/${runId}`, estimate: { nodes: 6 } });
  });

  it("get_map renders an outline with nodeIds and lesson state", async () => {
    const client = await connect(deps());
    const out = text(await client.callTool({ name: "get_map", arguments: { runId } }));
    expect(out).toContain(`- Photosynthesis [ready] (${rootId})`);
    expect(out).toContain(`  - Calvin cycle [being written] (${leafId})`);
  });

  it("get_lesson returns the article, sources and questions, never the answer key", async () => {
    const client = await connect(deps());
    const result = await client.callTool({ name: "get_lesson", arguments: { nodeId: rootId } });
    const out = text(result);
    expect(out).toContain("Plants turn light into sugar.");
    expect(out).toContain("1. https://en.wikipedia.org/wiki/Photosynthesis - light into sugar");
    expect(out).toContain("1. Q1?");
    expect(JSON.stringify(result)).not.toContain("answerIndex");
  });

  it("get_lesson on an unwritten lesson boosts it (free) and says to ask again", async () => {
    const d = deps();
    const client = await connect(d);
    const result = await client.callTool({ name: "get_lesson", arguments: { nodeId: leafId } });
    expect(text(result)).toContain("still being written");
    expect(d.calls.boost).toEqual([leafId, caller]);
    expect(result.structuredContent).toMatchObject({ state: "being written", boost: "promoted" });
  });

  it("find_lesson matches topics in the map", async () => {
    const client = await connect(deps());
    const result = await client.callTool({ name: "find_lesson", arguments: { runId, query: "carbon fixation" } });
    expect(result.structuredContent).toMatchObject({ matches: [{ nodeId: leafId, topic: "Calvin cycle" }] });
  });

  it("list_maps, submit_quiz_answers and mark_lesson_read pass the caller through", async () => {
    const d = deps();
    const client = await connect(d);
    await client.callTool({ name: "list_maps", arguments: { scope: "public" } });
    expect(d.calls.list).toEqual([20, { scope: "public", caller }]);
    const quiz = await client.callTool({ name: "submit_quiz_answers", arguments: { nodeId: rootId, answers: [0, 1, 0] } });
    expect(text(quiz)).toContain("Score: 2/3 (67%)");
    expect(d.calls.quiz).toEqual([rootId, [0, 1, 0], caller]);
    await client.callTool({ name: "mark_lesson_read", arguments: { nodeId: rootId } });
    expect(d.calls.read).toEqual([rootId, caller]);
  });

  it("an invalid argument is refused before any use-case runs", async () => {
    const d = deps();
    const client = await connect(d);
    const result = await client.callTool({ name: "submit_quiz_answers", arguments: { nodeId: rootId, answers: [0] } });
    expect(result.isError).toBe(true);
    expect(d.calls.quiz).toBeUndefined();
  });

  it("maps expected failures to tool errors the model can act on", async () => {
    const client = await connect(
      deps({
        getNode: () => ({ execute: async () => { throw new NodeNotFoundError(rootId); } }),
        startTreeBuild: () => ({ execute: async () => { throw new UnauthenticatedError("Sign in to build a map."); } }),
      }),
      undefined,
    );
    const missing = await client.callTool({ name: "get_lesson", arguments: { nodeId: rootId } });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain("No lesson with that nodeId");
    const anon = await client.callTool({ name: "build_learning_map", arguments: { prompt: "x" } });
    expect(text(anon)).toContain("https://polaris.example/keys");
  });

  it("an unexpected failure is a fixed sentence, logged, never the internal message", async () => {
    const logger = { error: vi.fn() };
    const d = deps({ getTree: () => ({ execute: async () => { throw new Error("db secret detail"); }, executeSince: async () => tree }) });
    const server = createPolarisMcpServer(d, caller, { uiOrigin: "https://p", version: "1", logger });
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(c);
    const result = await client.callTool({ name: "get_map", arguments: { runId } });
    expect(text(result)).not.toContain("db secret detail");
    expect(logger.error).toHaveBeenCalled();
  });
});
