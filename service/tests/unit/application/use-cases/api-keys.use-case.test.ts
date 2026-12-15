import { describe, expect, it } from "vitest";
import { createManageApiKeys, createResolveApiKey } from "../../../../src/application/use-cases/api-keys.use-case";
import { ApiKeyNotFoundError } from "../../../../src/domain/errors/api-key-not-found.error";
import { UnauthenticatedError } from "../../../../src/domain/errors/unauthenticated.error";
import { API_KEY_PATTERN } from "../../../../src/domain/schemas/api-key.schema";
import { createMemoryApiKeyStore } from "../../../../src/infrastructure/memory/memory-api-key.store";
import { hashApiKey } from "../../../../src/shared/api-key";

const alice = { userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
const bob = { userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };

function setup() {
  const store = createMemoryApiKeyStore();
  let n = 0;
  const manage = createManageApiKeys({
    apiKeys: store,
    ids: { next: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}` },
    randomBytes: (size) => new Uint8Array(size).fill(n + 1),
  });
  return { store, manage, resolve: createResolveApiKey({ apiKeys: store }) };
}

describe("API keys (C156)", () => {
  it("creates a well-formed key, stores only its hash, and resolves it to its owner", async () => {
    const { manage, resolve, store } = setup();
    const created = await manage.create("laptop", alice);
    expect(created.key).toMatch(API_KEY_PATTERN);
    expect(created.prefix).toBe(created.key.slice(0, 11));
    expect(await store.resolve(hashApiKey(created.key))).toBe(alice.userId);
    expect(await resolve.execute(created.key)).toEqual(alice);
    expect(JSON.stringify(await manage.list(alice))).not.toContain(created.key);
  });

  it("refuses an anonymous caller, and a learner cannot revoke someone else's key", async () => {
    const { manage } = setup();
    await expect(manage.create("x", undefined)).rejects.toBeInstanceOf(UnauthenticatedError);
    const key = await manage.create("x", alice);
    await expect(manage.revoke(key.id, bob)).rejects.toBeInstanceOf(ApiKeyNotFoundError);
    expect((await manage.list(alice)).keys).toHaveLength(1);
  });

  it("a revoked key stops resolving and leaves the list; a malformed key never reaches the store", async () => {
    const { manage, resolve } = setup();
    const key = await manage.create("x", alice);
    await manage.revoke(key.id, alice);
    expect(await resolve.execute(key.key)).toBeUndefined();
    expect((await manage.list(alice)).keys).toEqual([]);
    expect(await resolve.execute("pk_short")).toBeUndefined();
  });
});
