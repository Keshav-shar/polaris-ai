import { DomainError } from "./domain-error";

// How the cut-off showed itself (C133):
// - "length": the provider returned the text with `finish_reason: length`;
// - "provider-json": the provider's own JSON check rejected the reply (Groq `400 json_validate_failed`) on a call that
//   reasons at medium or more. Measured 2026-11-10, that is how most writer cut-offs arrive: reasoning plus a
//   scope-sized article runs past Groq's 3,072-token output ceiling, and the server refuses the half-written JSON.
export type TruncationSignal = "length" | "provider-json";

// A reply that ran out at the provider's output ceiling. Its text is a cut-off JSON object, so it is never parsed and
// never repaired (a repair would append ~3,000 dead tokens to the prompt, which is what turned these into 413s), and
// never re-sent unchanged to another model, which would hit the same ceiling. The structured generator retries ONCE
// at reasoning effort `low` (the user's choice, 2026-11-10); a second one is the node's failure. Mapped to 502 by
// interfaces/http/middleware (a backstop: no route calls the LLM in-request).
export class TruncatedOutputError extends DomainError {
  readonly code = "TRUNCATED_OUTPUT";

  constructor(
    readonly label: string,
    readonly model: string,
    readonly completionTokens: number | undefined,
    readonly signal: TruncationSignal = "length",
  ) {
    super(
      signal === "length"
        ? `the ${label} reply from ${model} was cut off at the output ceiling` +
            (completionTokens === undefined ? "" : ` (${completionTokens} tokens, reasoning included)`)
        : `the ${label} reply from ${model} was refused as incomplete JSON by the provider (likely the output ceiling)`,
    );
  }
}
