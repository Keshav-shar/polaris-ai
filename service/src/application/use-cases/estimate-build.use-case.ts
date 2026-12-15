import { DEFAULT_MAX_DEPTH, ESTIMATE_ARTICLES_PER_MINUTE } from "../../config/constants";
import type { BuildEstimate } from "../../domain/schemas/api.schema";
import { estimateCalls } from "../../domain/traversal/estimate-calls";

export type EstimateBuild = {
  // Omitted maxDepth = DEFAULT_MAX_DEPTH, the depth kickoff uses when neither the body nor the prompt names one.
  execute(maxDepth?: number): BuildEstimate;
};

// GET /api/trees/estimate (Phase 10.11): the same arithmetic kickoff warns with (estimateCalls, C57), shown BEFORE a
// build so a learner sees what a depth costs. Pure: no read, no LLM call, no quota spent.
export function createEstimateBuild({ maxNodesPerRun }: { maxNodesPerRun?: number | undefined }): EstimateBuild {
  return {
    execute(requested) {
      const maxDepth = requested ?? DEFAULT_MAX_DEPTH;
      const estimate = estimateCalls(maxDepth, maxNodesPerRun === undefined ? {} : { maxNodes: maxNodesPerRun });
      return {
        maxDepth,
        nodes: estimate.nodes,
        expandCalls: estimate.expandCalls,
        writerCalls: estimate.writerCalls,
        minutes: {
          low: Math.max(1, Math.round(estimate.writerCalls / ESTIMATE_ARTICLES_PER_MINUTE.FAST)),
          high: Math.max(1, Math.ceil(estimate.writerCalls / ESTIMATE_ARTICLES_PER_MINUTE.SLOW)),
        },
      };
    },
  };
}
