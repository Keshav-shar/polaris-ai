import { createHash } from "node:crypto";
import type { Request, Response } from "express";

// Poll responses change while a map builds and may be private: a browser may keep one only to REVALIDATE it, never to
// serve it unasked or to share it (Phase 10.11).
const REVALIDATE = "private, no-cache";

// A weak validator over the exact bytes sent, so equal bodies always share it.
function etagOf(json: string): string {
  return `W/"${createHash("sha1").update(json).digest("base64url")}"`;
}

function matches(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  return header.split(",").some((candidate) => {
    const value = candidate.trim();
    return value === "*" || value === etag || value === etag.slice(2);
  });
}

// Sends `body` as JSON with an ETag, or 304 with no body when the caller already holds it (Phase 10.11).
// Evaluated here rather than by Express's `req.fresh`: that check refuses any request carrying `Cache-Control:
// no-cache`, which fetch adds whenever If-None-Match is set and browsers send when revalidating, so it would never
// answer 304 to a poll. An origin server evaluates If-None-Match regardless of request cache directives (RFC 9110
// §13.1.2). Express's own ETag is off app-wide (app.ts), so this is the only validator.
export function sendRevalidating(req: Request, res: Response, body: unknown): void {
  const json = JSON.stringify(body);
  const etag = etagOf(json);
  res.set({ ETag: etag, "Cache-Control": REVALIDATE });
  if (matches(req.get("if-none-match"), etag)) {
    res.status(304).end();
    return;
  }
  res.type("application/json").send(json);
}
