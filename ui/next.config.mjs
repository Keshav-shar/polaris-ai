import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isDev = process.env.NODE_ENV === "development";

// The origin of a configured URL, or undefined when it is unset or not a URL (a typo must not widen the policy).
function originOf(value) {
  if (value === undefined || value === "") return undefined;
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

// Phase 11S (security.md): the browser may only talk to this app, the Polaris API and Supabase Auth, and load the
// Google Fonts stylesheet. Built from the NEXT_PUBLIC_* env at build time, so each deployment allows exactly its own
// API and auth origins. No nonces ("Without Nonces" in node_modules/next/dist/docs/01-app/02-guides/
// content-security-policy.md): the pages stay statically renderable, at the price of 'unsafe-inline' for scripts.
function contentSecurityPolicy() {
  const api = originOf(process.env.NEXT_PUBLIC_API_URL) ?? "http://localhost:4000";
  const supabase = originOf(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const connect = ["'self'", api, supabase].filter(Boolean).join(" ");
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' blob: data:",
    `connect-src ${connect}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  // Only when the API itself is https: upgrading a local http API call would break `next start` on a laptop.
  if (api.startsWith("https://")) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // ui/ imports types from ../service (src/lib/contract.ts), so pin the workspace root at the repo root
  // instead of letting Next guess from the nearest lockfile.
  turbopack: { root: repoRoot },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy() },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
