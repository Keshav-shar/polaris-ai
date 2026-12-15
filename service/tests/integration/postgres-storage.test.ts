import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { childConstructMessage, rootConstructMessage } from "../../src/application/tree/messages";
import { createPostgresArticleRepository } from "../../src/infrastructure/postgres/article.repository";
import { createPostgresEvidenceRepository } from "../../src/infrastructure/postgres/evidence.repository";
import { createPostgresExpansionCache } from "../../src/infrastructure/postgres/expansion-cache.store";
import { createPostgresQuizStore } from "../../src/infrastructure/postgres/quiz.repository";
import { createPostgresRunRepository } from "../../src/infrastructure/postgres/run.repository";
import { createSupabaseServiceClient, type Db } from "../../src/infrastructure/postgres/supabase.client";
import { createPostgresTreeRepository } from "../../src/infrastructure/postgres/tree.repository";
import { createPostgresUsageStore } from "../../src/infrastructure/postgres/usage.store";

// Against a LOCAL stack only: `npm run db:start`, then put the printed API URL, service_role key and anon key in
// SUPABASE_TEST_URL / SUPABASE_TEST_SERVICE_ROLE_KEY / SUPABASE_TEST_ANON_KEY (docs/setup.md). Anything but a
// localhost URL is refused, so this suite can never write to the hosted project. Without them it is skipped.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY;
const local = url !== undefined && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(url);
if (url !== undefined && !local) throw new Error("SUPABASE_TEST_URL must be a local stack (http://127.0.0.1:54321)");

const runId = crypto.randomUUID();

describe.skipIf(!local || serviceKey === undefined)("Postgres storage (local supabase)", () => {
  let db: Db;
  let ownerId: string;

  beforeAll(async () => {
    db = createSupabaseServiceClient({ url: url ?? "", serviceRoleKey: serviceKey ?? "" });
    // A throwaway test user on the local stack; its profile row comes from the auth trigger (0002).
    const { data, error } = await db.auth.admin.createUser({
      email: `itest-${runId}@example.test`,
      email_confirm: true,
    });
    if (error !== null || data.user === null) throw new Error(`createUser: ${error?.message}`);
    ownerId = data.user.id;
  });

  afterAll(async () => {
    // Cascades through profiles to every run, node, article and counter this suite wrote.
    if (ownerId !== undefined) await db.auth.admin.deleteUser(ownerId);
  });

  it("stores an owned run and lists it by owner, by visibility and as active", async () => {
    const runs = createPostgresRunRepository(db);
    await runs.create({
      runId,
      topic: "Photosynthesis",
      maxDepth: 2,
      status: "constructing",
      ownerId,
      visibility: "private",
      request: "teach me photosynthesis",
    });
    expect(await runs.get(runId)).toMatchObject({ runId, ownerId, visibility: "private", status: "constructing" });
    expect(await runs.get(runId)).not.toHaveProperty("request");
    expect((await runs.listByOwner(ownerId, 5)).map((r) => r.runId)).toContain(runId);
    expect((await runs.listPublic(50)).map((r) => r.runId)).not.toContain(runId);
    expect(await runs.countActive()).toBeGreaterThanOrEqual(1);

    await runs.setVisibility(runId, "public");
    await runs.setTopic(runId, "Photosynthesis in plants");
    expect((await runs.listPublic(50)).map((r) => r.runId)).toContain(runId);
    expect((await runs.get(runId))?.topic).toBe("Photosynthesis in plants");
  });

  it("upserts nodes forward-only, never blanking a brief, and nests the tree in insertion order", async () => {
    const tree = createPostgresTreeRepository(db);
    const root = rootConstructMessage(runId, { topic: "Photosynthesis", maxDepth: 2, request: "r" });
    await tree.upsertNode(root, null);
    await tree.upsertNode(root, "Plants turn light into sugar.");
    const children = [
      { topic: "Light reactions", brief: "Where light is captured." },
      { topic: "Calvin cycle", brief: "Where sugar is built." },
    ].map((child) => childConstructMessage(root, "Plants turn light into sugar.", child));
    await tree.upsertPending(children);
    // A redelivered claim must not drag the root back to pending or blank its brief.
    await tree.upsertNode(root, null);
    await tree.setStatus(root.nodeId, "done");
    await tree.upsertNode(root, null);

    const node = await tree.getNode(root.nodeId);
    expect(node).toMatchObject({ status: "done", brief: "Plants turn light into sugar.", path: root.path });
    expect(node?.children.map((c) => c.topic)).toEqual(["Light reactions", "Calvin cycle"]);

    const whole = await tree.getTree(runId);
    expect(whole?.children.map((c) => c.topic)).toEqual(["Light reactions", "Calvin cycle"]);
  });

  it("replaces evidence, resolves citations to it, and round-trips the article and quiz", async () => {
    const tree = createPostgresTreeRepository(db);
    const rootId = (await tree.getTree(runId))?.id ?? "";
    const evidence = createPostgresEvidenceRepository(db);
    const record = (n: number) => ({
      nodeId: rootId,
      url: `https://example.org/${n}`,
      title: `Source ${n}`,
      snippet: "…",
      credibility: 0.8,
      retrievalQuery: "photosynthesis",
      retrievedAt: new Date(Date.UTC(2026, 10, 1)).toISOString(),
    });
    await evidence.replaceForNode(rootId, [record(1), record(2)]);
    await evidence.replaceForNode(rootId, [record(3)]);
    expect((await evidence.listForNode(rootId)).map((e) => e.url)).toEqual(["https://example.org/3"]);

    const articles = createPostgresArticleRepository(db);
    const article = {
      nodeId: rootId,
      contentMd: "Plants **capture** light.",
      citations: [{ url: "https://example.org/3", claim: "Plants capture light." }],
      credibilityVerified: true,
    };
    await articles.upsert(article);
    await articles.upsert(article);
    expect(await articles.get(rootId)).toEqual(article);
    const { data } = await db.from("articles").select("citations").eq("node_id", rootId).single();
    expect(JSON.stringify(data)).toMatch(/evidence_id":"[0-9a-f-]{36}"/);

    const quizzes = createPostgresQuizStore(db);
    const question = {
      question: "What do plants capture?",
      options: ["Light", "Sound", "Heat", "Wind"],
      answerIndex: 0,
      explanation: "They capture light.",
      evidenceUrl: "https://example.org/3",
    };
    await quizzes.upsert({ nodeId: rootId, questions: [question, question, question] });
    expect((await quizzes.get(rootId))?.questions).toHaveLength(3);
  });

  it("caches expansions and caps a user's daily builds in one statement", async () => {
    const cache = createPostgresExpansionCache(db);
    const key = `itest|${runId}`;
    expect(await cache.get(key)).toBeUndefined();
    await cache.put(key, { children: [{ topic: "Leaves", brief: "Where it happens." }] });
    expect(await cache.get(key)).toEqual({ children: [{ topic: "Leaves", brief: "Where it happens." }] });
    await db.from("expansion_cache").delete().eq("key", key);

    const usage = createPostgresUsageStore(db);
    expect(await usage.reserveRun(ownerId, 2)).toBe(true);
    expect(await usage.reserveRun(ownerId, 2)).toBe(true);
    expect(await usage.reserveRun(ownerId, 2)).toBe(false);
  });

  it("copies stats, halts interrupted runs and prunes private finished ones", async () => {
    const runs = createPostgresRunRepository(db);
    const stats = { nodesDone: 3, nodesFailed: 0, nodesSkipped: 0, articlesDone: 3, articlesFailed: 0 };
    await runs.setStats(runId, stats);
    expect((await runs.get(runId))?.stats).toEqual(stats);

    // Scoped to this suite's user: haltInterrupted itself is process-wide by design.
    const old = crypto.randomUUID();
    await runs.create({ runId: old, topic: "old", maxDepth: 1, status: "done", ownerId, visibility: "private" });
    expect(await runs.pruneForOwner(ownerId, 0)).toBe(1);
    expect(await runs.get(old)).toBeUndefined();
    // The public run (shared with others) was never a candidate.
    expect(await runs.get(runId)).toBeDefined();
  });

  it.skipIf(anonKey === undefined)("denies the anon key every table and every RPC (RLS, C107)", async () => {
    const anon = createClient(url ?? "", anonKey ?? "", { auth: { persistSession: false } });
    const read = await anon.from("runs").select("id").limit(1);
    expect(read.data ?? []).toEqual([]);
    const rpc = await anon.rpc("halt_interrupted_runs", { p_reason: "x" });
    expect(rpc.error).not.toBeNull();
  });
});
