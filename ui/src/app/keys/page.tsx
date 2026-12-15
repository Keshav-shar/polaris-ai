import { ApiKeysPanel } from "../../components/api-keys-panel";

export default function KeysPage() {
  return (
    <div className="space-y-8">
      <div className="border-b border-rule pb-6">
        <h1 className="font-serif text-4xl font-bold tracking-wide text-ink md:text-5xl">API keys</h1>
        <p className="mt-2 text-sm text-muted">Let an AI assistant build maps and read lessons for you, over MCP.</p>
      </div>
      <ApiKeysPanel />
    </div>
  );
}
