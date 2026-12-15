import type { ApiKeyPort } from "../../application/ports/api-key.port";
import type { ApiKeySummary } from "../../domain/schemas/api-key.schema";

type Row = ApiKeySummary & { userId: string; keyHash: string; revokedAt: string | null };

const HOUR_MS = 3_600_000;

// api_keys in memory (C156), for tests and local runs with auth off.
export function createMemoryApiKeyStore({ now = Date.now }: { now?: () => number } = {}): ApiKeyPort {
  const rows: Row[] = [];
  const view = ({ id, name, prefix, createdAt, lastUsedAt }: Row): ApiKeySummary => ({ id, name, prefix, createdAt, lastUsedAt });
  const active = (userId: string): Row[] => rows.filter((row) => row.userId === userId && row.revokedAt === null);

  return {
    async create({ id, userId, name, prefix, keyHash }) {
      if (rows.some((row) => row.keyHash === keyHash)) throw new Error("api key hash collision");
      const row: Row = { id, userId, name, prefix, keyHash, createdAt: new Date(now()).toISOString(), lastUsedAt: null, revokedAt: null };
      rows.push(row);
      return view(row);
    },

    async listActive(userId) {
      return active(userId)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .map(view);
    },

    async countActive(userId) {
      return active(userId).length;
    },

    async revoke(userId, id) {
      const row = active(userId).find((candidate) => candidate.id === id);
      if (row === undefined) return false;
      row.revokedAt = new Date(now()).toISOString();
      return true;
    },

    async resolve(keyHash) {
      const row = rows.find((candidate) => candidate.keyHash === keyHash && candidate.revokedAt === null);
      if (row === undefined) return undefined;
      if (row.lastUsedAt === null || now() - Date.parse(row.lastUsedAt) > HOUR_MS) row.lastUsedAt = new Date(now()).toISOString();
      return row.userId;
    },
  };
}
