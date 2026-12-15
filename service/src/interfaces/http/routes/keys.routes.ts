import { Router } from "express";
import type { ManageApiKeys } from "../../../application/use-cases/api-keys.use-case";
import { ApiKeyIdParams, CreateApiKeyBody } from "../../../domain/schemas/api-key.schema";
import { readCaller } from "../middleware/auth.middleware";
import { validateBody, validateParams } from "../middleware/validate.middleware";

export type KeysRoutesDeps = { manageApiKeys(): ManageApiKeys };

// Mounted at /api/keys (C156). Auth: a signed-in learner (Supabase token; an API key is refused on /api), acting on
// their own keys only. Rate limit: the writes bucket for POST / DELETE. Cost: a row or two, no LLM call.
export function createKeysRouter({ manageApiKeys }: KeysRoutesDeps): Router {
  const body = validateBody(CreateApiKeyBody);
  const params = validateParams(ApiKeyIdParams);
  const router = Router();

  // The only response that ever carries a key's plaintext; it is not stored anywhere.
  router.post("/", body.middleware, async (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.status(201).json(await manageApiKeys().create(body.read(res).name, readCaller(res)));
  });

  router.get("/", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await manageApiKeys().list(readCaller(res)));
  });

  router.delete("/:keyId", params.middleware, async (_req, res) => {
    await manageApiKeys().revoke(params.read(res).keyId, readCaller(res));
    res.status(204).end();
  });

  return router;
}
