import { API_KEYS } from "../../config/constants";
import { ApiKeyLimitError } from "../../domain/errors/api-key-limit.error";
import { ApiKeyNotFoundError } from "../../domain/errors/api-key-not-found.error";
import { UnauthenticatedError } from "../../domain/errors/unauthenticated.error";
import { API_KEY_PATTERN, type ApiKeysResponse, type CreatedApiKey } from "../../domain/schemas/api-key.schema";
import type { Caller } from "../../domain/schemas/caller.schema";
import { apiKeyFrom, apiKeyPrefix, hashApiKey } from "../../shared/api-key";
import type { ApiKeyPort } from "../ports/api-key.port";
import type { IdGeneratorPort } from "../ports/id-generator.port";

export type ManageApiKeys = {
  create(name: string, caller: Caller | undefined): Promise<CreatedApiKey>;
  list(caller: Caller | undefined): Promise<ApiKeysResponse>;
  revoke(keyId: string, caller: Caller | undefined): Promise<void>;
};

export type ResolveApiKey = {
  // The key's owner as a Caller, or undefined for a malformed, unknown or revoked key.
  execute(key: string): Promise<Caller | undefined>;
};

// POST / GET / DELETE /api/keys (C156). Always a signed-in learner acting on their own keys; a key itself is never
// accepted on these routes (auth.middleware), so a leaked key cannot mint more. No LLM call, a row or two each.
export function createManageApiKeys(deps: {
  apiKeys: ApiKeyPort;
  ids: IdGeneratorPort;
  randomBytes: (size: number) => Uint8Array;
}): ManageApiKeys {
  const requireCaller = (caller: Caller | undefined): Caller => {
    if (caller === undefined) throw new UnauthenticatedError("Sign in to manage API keys.");
    return caller;
  };
  return {
    async create(name, caller) {
      const { userId } = requireCaller(caller);
      if ((await deps.apiKeys.countActive(userId)) >= API_KEYS.MAX_PER_USER) throw new ApiKeyLimitError(API_KEYS.MAX_PER_USER);
      const key = apiKeyFrom(deps.randomBytes(API_KEYS.SECRET_BYTES));
      const summary = await deps.apiKeys.create({
        id: deps.ids.next(),
        userId,
        name,
        prefix: apiKeyPrefix(key),
        keyHash: hashApiKey(key),
      });
      return { ...summary, key };
    },

    async list(caller) {
      const { userId } = requireCaller(caller);
      return { keys: await deps.apiKeys.listActive(userId), max: API_KEYS.MAX_PER_USER };
    },

    async revoke(keyId, caller) {
      const { userId } = requireCaller(caller);
      if (!(await deps.apiKeys.revoke(userId, keyId))) throw new ApiKeyNotFoundError();
    },
  };
}

export function createResolveApiKey({ apiKeys }: { apiKeys: ApiKeyPort }): ResolveApiKey {
  return {
    async execute(key) {
      if (!API_KEY_PATTERN.test(key)) return undefined;
      const userId = await apiKeys.resolve(hashApiKey(key));
      return userId === undefined ? undefined : { userId };
    },
  };
}
