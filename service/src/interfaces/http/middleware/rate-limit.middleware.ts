import type { RequestHandler } from "express";
import { RateLimitedError } from "../../../domain/errors/rate-limited.error";

export type TokenBucketOptions = {
  // Bucket size AND refill rate: a burst of this many, then one every 60 / perMinute seconds.
  perMinute: number;
  // Distinct keys remembered; the least recently seen is forgotten first, so memory stays bounded under a flood of
  // addresses. A forgotten key comes back with a full bucket - the same as a client the process never saw.
  maxKeys: number;
  now: () => number;
};

// Keyed token buckets (Phase 11S). `take` answers 0 when the request is admitted, else the ms until one token is back.
// A refused request spends nothing, so a client that waits the stated time is always admitted.
export function createTokenBuckets({ perMinute, maxKeys, now }: TokenBucketOptions): {
  take(key: string): number;
  size(): number;
} {
  const msPerToken = 60_000 / perMinute;
  // Map keeps insertion order; re-inserting on every touch makes the first key the least recently seen.
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    take(key) {
      const at = now();
      const prior = buckets.get(key);
      const tokens = prior === undefined ? perMinute : Math.min(perMinute, prior.tokens + (at - prior.at) / msPerToken);
      buckets.delete(key);
      const admitted = tokens >= 1;
      buckets.set(key, { tokens: admitted ? tokens - 1 : tokens, at });
      while (buckets.size > maxKeys) {
        const oldest = buckets.keys().next();
        if (oldest.done === true) break;
        buckets.delete(oldest.value);
      }
      return admitted ? 0 : Math.ceil((1 - tokens) * msPerToken);
    },
    size: () => buckets.size,
  };
}

// Per client address. `req.ip` is the client only when `trust proxy` matches the hops in front (TRUST_PROXY); without
// it, every request behind a proxy shares the proxy's address and one bucket.
export function createRateLimit(options: TokenBucketOptions): RequestHandler {
  const buckets = createTokenBuckets(options);
  return (req, _res, next) => {
    const wait = buckets.take(req.ip ?? req.socket.remoteAddress ?? "unknown");
    next(wait === 0 ? undefined : new RateLimitedError(wait));
  };
}
