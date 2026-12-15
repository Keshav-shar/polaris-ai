import { z } from "zod";
import type { ApiKeyPort } from "../../application/ports/api-key.port";
import type { ApiKeySummary } from "../../domain/schemas/api-key.schema";
import { check } from "./postgres-error";
import type { Db } from "./supabase.client";

const COLUMNS = "id, name, prefix, created_at, last_used_at";
const KeyRow = z.object({
  id: z.uuid(),
  name: z.string(),
  prefix: z.string(),
  created_at: z.string(),
  last_used_at: z.string().nullable(),
});

function toSummary(raw: unknown): ApiKeySummary {
  const row = KeyRow.parse(raw);
  return { id: row.id, name: row.name, prefix: row.prefix, createdAt: row.created_at, lastUsedAt: row.last_used_at };
}

// api_keys (0019, C156). Every read is scoped to one user id: with the service-role key, that filter is the access
// rule. Hashes go in and never come back out.
export function createPostgresApiKeyRepository(db: Db): ApiKeyPort {
  const keys = () => db.from("api_keys");
  return {
    async create({ id, userId, name, prefix, keyHash }) {
      const result = await keys()
        .insert({ id, user_id: userId, name, prefix, key_hash: keyHash })
        .select(COLUMNS)
        .single();
      check("apiKeys.create", result);
      return toSummary(result.data);
    },

    async listActive(userId) {
      const result = await keys()
        .select(COLUMNS)
        .eq("user_id", userId)
        .is("revoked_at", null)
        .order("created_at", { ascending: false });
      check("apiKeys.listActive", result);
      return (result.data ?? []).map(toSummary);
    },

    async countActive(userId) {
      // A plain select, not a HEAD count: a HEAD request reads a missing table as 0 (the C143 lesson).
      const result = await keys().select("id").eq("user_id", userId).is("revoked_at", null);
      check("apiKeys.countActive", result);
      return (result.data ?? []).length;
    },

    async revoke(userId, id) {
      const result = await keys()
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", id)
        .eq("user_id", userId)
        .is("revoked_at", null)
        .select("id");
      check("apiKeys.revoke", result);
      return (result.data ?? []).length > 0;
    },

    async resolve(keyHash) {
      const result = await db.rpc("resolve_api_key", { p_hash: keyHash });
      check("apiKeys.resolve", result);
      return result.data === null ? undefined : z.uuid().parse(result.data);
    },
  };
}
