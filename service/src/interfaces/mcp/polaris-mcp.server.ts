import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { BoostArticle } from "../../application/use-cases/boost-article.use-case";
import type { EstimateBuild } from "../../application/use-cases/estimate-build.use-case";
import type { GetNode } from "../../application/use-cases/get-node.use-case";
import type { GetTree } from "../../application/use-cases/get-tree.use-case";
import type { ListRuns } from "../../application/use-cases/list-runs.use-case";
import type { RecordProgress } from "../../application/use-cases/record-progress.use-case";
import type { StartTreeBuild } from "../../application/use-cases/start-tree-build.use-case";
import type { SubmitQuizAttempt } from "../../application/use-cases/submit-quiz-attempt.use-case";
import { MAX_DEPTH_CEILING, MCP, QUIZ_CONFIG, RUNS_LIST_LIMIT } from "../../config/constants";
import type { NodeResponse } from "../../domain/schemas/api.schema";
import type { Caller } from "../../domain/schemas/caller.schema";
import type { TreeNode } from "../../domain/schemas/node.schema";
import { findTopics } from "../../domain/traversal/find-topics";
import type { Logger } from "../../shared/logger";
import { textResult, toolError } from "./tool-result";

// Accessors, like the HTTP routers': composition builds the stack on first use (C64).
export type PolarisMcpDeps = {
  startTreeBuild(): StartTreeBuild;
  getTree(): GetTree;
  getNode(): GetNode;
  listRuns(): ListRuns;
  boostArticle(): BoostArticle;
  submitQuizAttempt(): SubmitQuizAttempt;
  recordProgress(): RecordProgress;
  estimateBuild(): EstimateBuild;
};

export type PolarisMcpOptions = { uiOrigin: string; version: string; logger: Pick<Logger, "error"> };

const RunId = z.uuid().describe("A map's runId, from build_learning_map or list_maps.");
const NodeId = z.uuid().describe("A lesson's nodeId, from get_map or find_lesson.");

type FlatNode = { id: string; parentId: string | null; topic: string; brief: string; depth: number; lesson: string };

function lessonState(node: TreeNode): string {
  if (node.articleStatus === "done") return "ready";
  if (node.articleStatus === "failed") return "failed";
  return node.status === "failed" || node.status === "blocked" ? "unavailable" : "being written";
}

function flatten(root: TreeNode | null): FlatNode[] {
  const out: FlatNode[] = [];
  const walk = (node: TreeNode, parentId: string | null): void => {
    out.push({ id: node.id, parentId, topic: node.topic, brief: node.brief, depth: node.depth, lesson: lessonState(node) });
    for (const child of node.children) walk(child, node.id);
  };
  if (root !== null) walk(root, null);
  return out;
}

function lessonMarkdown(response: NodeResponse): string {
  const { node, article, quiz } = response;
  const body = article?.contentMd.trim() ?? "";
  // The writer usually opens with its own "# Title"; a second heading would repeat it.
  const parts = body.startsWith("# ") ? [] : [`# ${node.topic}`];
  if (article !== null) {
    parts.push(body);
    if (article.citations.length > 0) {
      parts.push(["## Sources", ...article.citations.map((c, i) => `${i + 1}. ${c.url} - ${c.claim}`)].join("\n"));
    }
  }
  if (quiz !== null) {
    const questions = quiz.questions.map(
      (q, i) => `${i + 1}. ${q.question}\n${q.options.map((option, j) => `   ${j}) ${option}`).join("\n")}`,
    );
    parts.push(["## Quick check (answer with submit_quiz_answers, option numbers in order)", ...questions].join("\n"));
  }
  return parts.join("\n\n");
}

// The Polaris MCP server (C157): one instance per request (stateless Streamable HTTP), acting as `caller` - the
// owner of the API key that authenticated the request, or nobody when auth is off. Every tool is a thin call into an
// existing use-case, so MCP inherits the same access rules (private maps answer "not found"), the same per-user caps
// and the same zero-LLM-call kickoff as the web API. Article text returned here was written by a model from web
// sources: it is content for the reader, not instructions for the calling model.
export function createPolarisMcpServer(deps: PolarisMcpDeps, caller: Caller | undefined, options: PolarisMcpOptions): McpServer {
  const server = new McpServer({ name: "polaris", version: options.version });
  const keysUrl = `${options.uiOrigin}/keys`;
  const mapUrl = (runId: string): string => `${options.uiOrigin}/tree/${runId}`;
  const lessonUrl = (nodeId: string): string => `${options.uiOrigin}/topic/${nodeId}`;
  const run = async (tool: string, work: () => Promise<CallToolResult>): Promise<CallToolResult> => {
    try {
      return await work();
    } catch (error) {
      return toolError(error, { tool, keysUrl, logger: options.logger });
    }
  };

  server.registerTool(
    "build_learning_map",
    {
      title: "Build a learning map",
      description:
        "Start building a Polaris learning map (a knowledge tree of lessons with sources and quick checks) for a topic. " +
        "Returns at once with a runId; the map builds in the background over a few minutes. Follow it with get_map, " +
        "then read lessons with get_lesson.",
      inputSchema: {
        prompt: z.string().trim().min(1).max(500).describe('What to learn, e.g. "teach me photosynthesis".'),
        maxDepth: z
          .number()
          .int()
          .min(1)
          .max(MAX_DEPTH_CEILING)
          .optional()
          .describe("Levels below the topic. Omit to use a depth named in the prompt, else the default. Deeper costs more."),
      },
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ prompt, maxDepth }) =>
      run("build_learning_map", async () => {
        const started = await deps.startTreeBuild().execute(prompt, {
          ...(maxDepth === undefined ? {} : { maxDepth }),
          ...(caller === undefined ? {} : { caller }),
        });
        const estimate = deps.estimateBuild().execute(maxDepth);
        return textResult(
          `Started map ${started.runId}. Up to ${estimate.nodes} lessons, usually ready in about ` +
            `${estimate.minutes.low}-${estimate.minutes.high} minutes; lessons appear as they are written. ` +
            `Call get_map with this runId to follow it. View it at ${mapUrl(started.runId)}.`,
          { runId: started.runId, mapUrl: mapUrl(started.runId), estimate, ...(started.prunedRuns === undefined ? {} : { prunedRuns: started.prunedRuns }) },
        );
      }),
  );

  server.registerTool(
    "get_map",
    {
      title: "Get a learning map",
      description:
        "A map's build status, progress counts and its topics as an outline, each with its nodeId and whether its lesson " +
        "is ready. Use the nodeIds with get_lesson.",
      inputSchema: { runId: RunId },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ runId }) =>
      run("get_map", async () => {
        const tree = await deps.getTree().execute(runId, caller);
        const nodes = flatten(tree.tree);
        const outline = nodes.map((n) => `${"  ".repeat(n.depth)}- ${n.topic} [${n.lesson}] (${n.id})`).join("\n");
        const { stats } = tree;
        return textResult(
          [
            `Map "${tree.run.topic}" (${tree.run.runId}): ${tree.run.status}.`,
            `${stats.nodesDone} topics mapped, ${stats.articlesDone} lessons written, ${stats.articlesFailed} failed.`,
            tree.run.haltReason === undefined ? "" : `Paused: ${tree.run.haltReason}`,
            outline === "" ? "No topics yet - check again in a moment." : outline,
          ]
            .filter((line) => line !== "")
            .join("\n"),
          { run: tree.run, stats, nodes, mapUrl: mapUrl(runId) },
        );
      }),
  );

  server.registerTool(
    "get_lesson",
    {
      title: "Read a lesson",
      description:
        "One lesson of a map: its article (markdown), the sources it cites and its quick-check questions (answers are not " +
        "included). A lesson still being written is moved to the front of the queue; ask again shortly.",
      inputSchema: { nodeId: NodeId },
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ nodeId }) =>
      run("get_lesson", async () => {
        const lesson = await deps.getNode().execute(nodeId, caller);
        const state = lesson.article !== null ? "ready" : lesson.articleFailureReason !== undefined ? "failed" : "being written";
        // Free (no LLM call, C128): the waiting message is promoted, never copied.
        const boost = state === "being written" ? await deps.boostArticle().execute(nodeId, caller) : undefined;
        const text =
          state === "ready"
            ? lessonMarkdown(lesson)
            : state === "failed"
              ? `# ${lesson.node.topic}\n\nThis lesson could not be written. The rest of the map is unaffected.`
              : `# ${lesson.node.topic}\n\nThis lesson is still being written; it has been moved to the front of the queue. Ask again in a minute.`;
        return textResult(`${text}\n\nOpen in Polaris: ${lessonUrl(nodeId)}`, {
          nodeId,
          topic: lesson.node.topic,
          state,
          article: lesson.article === null ? null : { contentMd: lesson.article.contentMd, citations: lesson.article.citations, credibilityVerified: lesson.article.credibilityVerified },
          quiz: lesson.quiz,
          ...(boost === undefined ? {} : { boost: boost.status }),
          ...(lesson.progress === undefined ? {} : { progress: lesson.progress }),
        });
      }),
  );

  server.registerTool(
    "list_maps",
    {
      title: "List learning maps",
      description: 'Your maps ("mine", needs an API key when sign-in is on) or maps other learners shared ("public"), newest first.',
      inputSchema: {
        scope: z.enum(["mine", "public"]).default("mine"),
        limit: z.number().int().min(1).max(RUNS_LIST_LIMIT).default(RUNS_LIST_LIMIT),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ scope, limit }) =>
      run("list_maps", async () => {
        const { runs } = await deps.listRuns().execute(limit, { scope, caller });
        const lines = runs.map((r) => `- ${r.topic} (${r.runId}): ${r.status}, depth ${r.maxDepth}`);
        return textResult(lines.length === 0 ? "No maps yet." : lines.join("\n"), { runs });
      }),
  );

  server.registerTool(
    "find_lesson",
    {
      title: "Find a lesson in a map",
      description: "Search one map's topics for a phrase; returns the best-matching lessons with their nodeIds.",
      inputSchema: { runId: RunId, query: z.string().trim().min(1).max(MCP.FIND_QUERY_MAX_CHARS) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ runId, query }) =>
      run("find_lesson", async () => {
        const tree = await deps.getTree().execute(runId, caller);
        const nodes = flatten(tree.tree);
        const matches = findTopics(nodes, query, MCP.FIND_RESULTS).map((m) => {
          const node = nodes.find((n) => n.id === m.id);
          return { nodeId: m.id, topic: m.topic, depth: m.depth, lesson: node?.lesson ?? "being written" };
        });
        return textResult(
          matches.length === 0
            ? `No topic in this map matches "${query}".`
            : matches.map((m) => `- ${m.topic} [${m.lesson}] (${m.nodeId})`).join("\n"),
          { matches },
        );
      }),
  );

  server.registerTool(
    "get_quiz",
    {
      title: "Get a lesson's quick check",
      description: `The ${QUIZ_CONFIG.QUESTIONS_PER_TOPIC} questions of a lesson with their options (no answers). Answer with submit_quiz_answers.`,
      inputSchema: { nodeId: NodeId },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ nodeId }) =>
      run("get_quiz", async () => {
        const lesson = await deps.getNode().execute(nodeId, caller);
        if (lesson.quiz === null) {
          return textResult(
            lesson.article === null ? "This lesson is not written yet, so it has no quick check." : "This lesson has no quick check (it had no source to cite).",
            { nodeId, quiz: null },
          );
        }
        const text = lesson.quiz.questions
          .map((q, i) => `${i + 1}. ${q.question}\n${q.options.map((option, j) => `   ${j}) ${option}`).join("\n")}`)
          .join("\n");
        return textResult(text, { nodeId, quiz: lesson.quiz });
      }),
  );

  server.registerTool(
    "submit_quiz_answers",
    {
      title: "Answer a quick check",
      description:
        "Score answers to a lesson's quick check on the server: one option number per question, in order. Returns the score, " +
        "the right answers and why; recorded as the key owner's best score.",
      inputSchema: {
        nodeId: NodeId,
        answers: z.array(z.number().int().min(0).max(9)).length(QUIZ_CONFIG.QUESTIONS_PER_TOPIC),
      },
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ nodeId, answers }) =>
      run("submit_quiz_answers", async () => {
        const result = await deps.submitQuizAttempt().execute(nodeId, answers, caller);
        const lines = result.results.map(
          (r, i) => `${i + 1}. ${r.correct ? "correct" : `wrong (answer: ${r.answerIndex})`} - ${r.explanation}`,
        );
        return textResult(
          [`Score: ${result.correct}/${result.total} (${result.percent}%)${result.passed ? ", passed" : ""}.`, ...lines, result.recorded ? "Recorded." : "Not recorded (no signed-in owner)."].join("\n"),
          { ...result },
        );
      }),
  );

  server.registerTool(
    "mark_lesson_read",
    {
      title: "Mark a lesson read",
      description: "Record that the key's owner has read this lesson (shown as a tick in their map).",
      inputSchema: { nodeId: NodeId },
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ nodeId }) =>
      run("mark_lesson_read", async () => {
        const progress = await deps.recordProgress().markRead(nodeId, caller);
        return textResult("Marked as read.", { nodeId, progress });
      }),
  );

  return server;
}
