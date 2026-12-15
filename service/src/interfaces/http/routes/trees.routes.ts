import { Router } from "express";
import type { EstimateBuild } from "../../../application/use-cases/estimate-build.use-case";
import type { GetTree } from "../../../application/use-cases/get-tree.use-case";
import type { SetRunVisibility } from "../../../application/use-cases/set-run-visibility.use-case";
import type { StartTreeBuild } from "../../../application/use-cases/start-tree-build.use-case";
import { EstimateQuery, RunIdParams, TreeQuery, TreeRequestBody, VisibilityBody } from "../../../domain/schemas/api.schema";
import { readCaller } from "../middleware/auth.middleware";
import { sendRevalidating } from "../middleware/conditional.middleware";
import { validateBody, validateParams, validateQuery } from "../middleware/validate.middleware";

// Accessors, not the use-cases themselves: composition builds the stack on first use, so an unconfigured
// LLM throws EnvError per request (503) instead of killing a server whose job is to answer that 503.
// Calling startTreeBuild() also ensures the local worker is draining (composition/container.ts).
export type TreesRoutesDeps = {
  startTreeBuild(): StartTreeBuild;
  getTree(): GetTree;
  setRunVisibility(): SetRunVisibility;
  estimateBuild(): EstimateBuild;
};


// Mounted at /api/trees. Handlers stay thin: validate, call one use-case, map the result. Express 5
// forwards a rejected handler promise to the error middleware, so failures need no try/catch here.
// The caller comes from auth.middleware, mounted on /api before every router (C105).
export function createTreesRouter({ startTreeBuild, getTree, setRunVisibility, estimateBuild }: TreesRoutesDeps): Router {
  const body = validateBody(TreeRequestBody);
  const query = validateQuery(TreeQuery);
  const estimateQuery = validateQuery(EstimateQuery);
  const visibility = validateBody(VisibilityBody);
  const params = validateParams(RunIdParams);
  const router = Router();

  // 202, never 201: the tree does not exist yet. The build runs on the queue, and the caller polls GET.
  // Auth: signed-in when auth is on (401 otherwise). Limits: MAX_CONCURRENT_RUNS, MAX_RUNS_PER_USER_PER_DAY,
  // MAX_STORED_RUNS_PER_USER (pruning); per-IP RATE_LIMIT_TREES_PER_MIN (app.ts).
  router.post("/", body.middleware, async (_req, res) => {
    const { prompt, maxDepth } = body.read(res);
    const caller = readCaller(res);
    const options = {
      ...(maxDepth === undefined ? {} : { maxDepth }),
      ...(caller === undefined ? {} : { caller }),
    };
    const result = await startTreeBuild().execute(prompt, Object.keys(options).length === 0 ? undefined : options);
    res.status(202).json(result);
  });

  // Before /:runId, which would read "estimate" as a malformed run id. Auth: none. Pure arithmetic: no read, no LLM call.
  router.get("/estimate", estimateQuery.middleware, (_req, res) => {
    res.json(estimateBuild().execute(estimateQuery.read(res).maxDepth));
  });

  // Auth: none for a non-private run; the owner for a private one (404 to anyone else). `?since=` = a delta while the
  // run is still changing (Phase 10.11).
  // An unchanged poll answers 304 with no body (ETag over the response, 10.11).
  router.get("/:runId", params.middleware, query.middleware, async (req, res) => {
    const { runId } = params.read(res);
    const { since } = query.read(res);
    const caller = readCaller(res);
    const body = since === undefined ? await getTree().execute(runId, caller) : await getTree().executeSince(runId, since, caller);
    sendRevalidating(req, res, body);
  });

  // Auth: the owner only (401 signed out, 404 for anyone else). One row updated, no LLM call.
  router.patch("/:runId", params.middleware, visibility.middleware, async (_req, res) => {
    res.json(
      await setRunVisibility().execute(params.read(res).runId, visibility.read(res).visibility, readCaller(res)),
    );
  });

  return router;
}
