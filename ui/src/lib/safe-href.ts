// The UI's own check before any server-supplied URL becomes an `href` (Phase 11S, security.md: XSS through model
// output). The service already restricts these fields to http(s) (`HttpUrl`, C95); this is the second, independent
// gate, so a schema regression or a bad stored row can never put `javascript:` / `data:` into a link.
export function safeHref(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}
