import type { ApiKeySummary } from "../../domain/schemas/api-key.schema";

export type NewApiKey = { id: string; userId: string; name: string; prefix: string; keyHash: string };

// Personal API keys (C156). Postgres `api_keys` (0019), in memory for tests and local runs. Only HASHES are stored.
export type ApiKeyPort = {
  create(key: NewApiKey): Promise<ApiKeySummary>;
  // Active keys only, newest first.
  listActive(userId: string): Promise<ApiKeySummary[]>;
  countActive(userId: string): Promise<number>;
  // false when no active key with this id belongs to this user.
  revoke(userId: string, id: string): Promise<boolean>;
  // The owner of an active key with this hash, or undefined. Stamps last use (at most hourly).
  resolve(keyHash: string): Promise<string | undefined>;
};
