"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { createApiKey, listApiKeys, mcpUrl, revokeApiKey } from "../lib/api-client";
import type { ApiKeySummary, CreatedApiKey } from "../lib/contract";
import { friendlyError } from "../lib/friendly-error";
import { useSession } from "../lib/use-session";

const FIELD =
  "w-full rounded-xl border border-line bg-white px-4 py-3 text-sm text-ink-soft placeholder-faint focus:outline-none focus:ring-1 focus:ring-gold";

function formatDate(iso: string | null): string {
  return iso === null ? "never" : new Date(iso).toLocaleDateString();
}

// Personal API keys for the MCP endpoint (C156): create one (shown ONCE), list, revoke. A key lets an AI assistant
// build maps and read lessons as you; it cannot manage keys or change sharing.
export function ApiKeysPanel() {
  const session = useSession();
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [max, setMax] = useState(5);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<CreatedApiKey | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const signedIn = session.status === "signed-in";

  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    listApiKeys(controller.signal)
      .then((res) => {
        setKeys(res.keys);
        setMax(res.max);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(friendlyError(err, "We couldn't load your keys."));
      });
    return () => controller.abort();
  }, [signedIn]);

  if (session.status === "disabled") {
    return <p className="text-sm text-muted">Sign-in is off on this server, so the MCP endpoint needs no key: {mcpUrl}</p>;
  }
  if (!signedIn) {
    return (
      <p className="text-sm text-muted">
        <Link href="/sign-in?next=/keys" className="font-semibold text-gold-ink hover:underline">Sign in</Link> to create an
        API key for your AI assistant.
      </p>
    );
  }

  const create = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (name.trim() === "" || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const created = await createApiKey(name.trim());
      setFresh(created);
      setCopied(false);
      setName("");
      setKeys((prev) => [{ id: created.id, name: created.name, prefix: created.prefix, createdAt: created.createdAt, lastUsedAt: null }, ...prev]);
    } catch (err) {
      setError(friendlyError(err, "We couldn't create a key."));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string): Promise<void> => {
    setError(undefined);
    try {
      await revokeApiKey(id);
      setKeys((prev) => prev.filter((key) => key.id !== id));
      if (fresh?.id === id) setFresh(undefined);
    } catch (err) {
      setError(friendlyError(err, "We couldn't revoke that key."));
    }
  };

  const copy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const snippet = `claude mcp add --transport http polaris ${mcpUrl} --header "Authorization: Bearer ${fresh?.key ?? "<your key>"}"`;

  return (
    <div className="space-y-6">
      {fresh === undefined ? null : (
        <section role="status" className="parchment-card space-y-3 rounded-2xl border border-gold p-5">
          <h2 className="font-serif text-lg font-semibold text-ink">Your new key - copy it now</h2>
          <p className="text-xs text-muted">This is the only time it is shown. Store it like a password.</p>
          <code className="block break-all rounded-lg bg-gold-soft p-3 font-code text-xs text-ink">{fresh.key}</code>
          <button type="button" onClick={() => void copy(fresh.key)} className="cursor-pointer text-xs font-semibold text-gold-ink hover:underline">
            {copied ? "Copied" : "Copy key"}
          </button>
        </section>
      )}

      <form onSubmit={create} className="parchment-card flex flex-col gap-3 rounded-2xl p-5 sm:flex-row">
        <label htmlFor="key-name" className="sr-only">Key name</label>
        <input
          id="key-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          placeholder='Name it after where it is used, e.g. "Claude Desktop"'
          className={FIELD}
          disabled={busy || keys.length >= max}
        />
        <button
          type="submit"
          disabled={busy || name.trim() === "" || keys.length >= max}
          className="cursor-pointer rounded-xl bg-ink px-6 py-3 text-xs font-semibold uppercase tracking-widest text-parchment disabled:cursor-not-allowed disabled:opacity-50"
        >
          Create key
        </button>
      </form>
      {keys.length >= max ? <p className="text-xs text-warn">You have {max} keys, the most allowed. Revoke one to create another.</p> : null}
      {error === undefined ? null : (
        <p role="alert" className="rounded-xl border border-danger/30 bg-danger-soft p-3 text-sm text-danger">{error}</p>
      )}

      <section aria-label="Your keys" className="space-y-2">
        {keys.length === 0 ? (
          <p className="text-sm text-muted">No keys yet.</p>
        ) : (
          <ul className="divide-y divide-rule rounded-2xl border border-line bg-card">
            {keys.map((key) => (
              <li key={key.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                <span>
                  <span className="font-semibold text-ink">{key.name}</span>{" "}
                  <code className="font-code text-xs text-subtle">{key.prefix}...</code>
                  <span className="block text-[11px] text-faint">
                    Created {formatDate(key.createdAt)} · last used {formatDate(key.lastUsedAt)}
                  </span>
                </span>
                <button type="button" onClick={() => void revoke(key.id)} className="cursor-pointer text-xs font-semibold text-danger hover:underline">
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Connect an assistant" className="parchment-card space-y-2 rounded-2xl p-5 text-sm text-muted">
        <h2 className="font-serif text-lg font-semibold text-ink">Connect an AI assistant</h2>
        <p>
          MCP endpoint: <code className="font-code text-xs text-ink">{mcpUrl}</code>. With Claude Code:
        </p>
        <code className="block break-all rounded-lg bg-gold-soft p-3 font-code text-xs text-ink">{snippet}</code>
        <p className="text-xs">
          Tools: build_learning_map, get_map, get_lesson, find_lesson, list_maps, get_quiz, submit_quiz_answers,
          mark_lesson_read. A key acts as you, within your daily build limit; it cannot create keys or change sharing.
        </p>
      </section>
    </div>
  );
}
