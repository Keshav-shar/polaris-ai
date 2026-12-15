import type { RequestHandler } from "express";
import { HTTP_EDGE } from "../../../config/constants";

// Every API response is JSON for a script, never a page: nothing in it may load, frame or be sniffed into HTML
// (security.md: clickjacking, MIME sniffing, referrer leaks). HSTS only behind a proxy that terminates https
// (TRUST_PROXY > 0); sending it from a plain-http local server would be meaningless.
export function createSecurityHeaders({ hsts }: { hsts: boolean }): RequestHandler {
  const headers: Record<string, string> = {
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  };
  if (hsts) headers["Strict-Transport-Security"] = `max-age=${HTTP_EDGE.HSTS_MAX_AGE_SECONDS}; includeSubDomains`;
  return (_req, res, next) => {
    res.set(headers);
    next();
  };
}
