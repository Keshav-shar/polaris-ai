// Relative imports only: ui/ type-checks this file (docs/conflicts.md C41).
import { z } from "zod";
import { API_KEYS } from "../../config/constants";

// A personal API key (C156): `pk_` + 43 base64url characters. Authenticates MCP calls as its owner.
export const API_KEY_PATTERN = /^pk_[A-Za-z0-9_-]{43}$/;

export const CreateApiKeyBody = z.strictObject({
  name: z.string().trim().min(1).max(API_KEYS.NAME_MAX_CHARS),
});
export type CreateApiKeyBody = z.infer<typeof CreateApiKeyBody>;

export const ApiKeyIdParams = z.object({ keyId: z.uuid() });
export type ApiKeyIdParams = z.infer<typeof ApiKeyIdParams>;

// What the library shows of a key: never the key itself, never its hash.
export const ApiKeySummary = z.object({
  id: z.uuid(),
  name: z.string(),
  prefix: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type ApiKeySummary = z.infer<typeof ApiKeySummary>;

// The answer to creating a key: the only time its plaintext leaves the service.
export const CreatedApiKey = ApiKeySummary.extend({ key: z.string().regex(API_KEY_PATTERN) });
export type CreatedApiKey = z.infer<typeof CreatedApiKey>;

export const ApiKeysResponse = z.object({ keys: z.array(ApiKeySummary), max: z.number().int().min(1) });
export type ApiKeysResponse = z.infer<typeof ApiKeysResponse>;
