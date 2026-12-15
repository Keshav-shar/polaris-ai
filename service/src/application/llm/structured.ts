import { z } from "zod";
import { LLM, LLM_CALL_PROFILE, TEMPERATURE_BY_LABEL } from "../../config/constants";
import { StructuredOutputError } from "../../domain/errors/structured-output.error";
import { TruncatedOutputError } from "../../domain/errors/truncated-output.error";
import type { ChatMessage, ChatOptions, ChatPriority, LlmPort } from "../ports/llm.port";
import { responseSchemaFor } from "./json-schema";

export type JsonExtraction = { ok: true; value: unknown } | { ok: false; error: string };

const FENCE = /```(?:json)?\s*([\s\S]*?)```/i;

// Models wrap JSON in code fences or prose; take the fenced body, else the outermost braces.
export function extractJson(text: string): JsonExtraction {
  const fenced = FENCE.exec(text)?.[1];
  let candidate = fenced ?? text;
  if (fenced === undefined) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end < start) return { ok: false, error: "No JSON object found in the reply." };
    candidate = text.slice(start, end + 1);
  }
  try {
    return { ok: true, value: JSON.parse(candidate) };
  } catch (error) {
    return { ok: false, error: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export type StructuredRequest<S extends z.ZodType> = {
  schema: S;
  system: string;
  user: string;
  // Names the caller in errors and logs (e.g. "expand", "writer").
  label: string;
  // Defaults to TEMPERATURE_BY_LABEL[label]; the adapter ignores it unless a provider temperature is configured.
  temperature?: number;
  // Sampling seed (e.g. seedFor(nodeId)); the adapter ignores it unless seeding is enabled.
  seed?: number;
  // Where the call waits for an LLM slot (C129). Every repair attempt keeps it.
  priority?: ChatPriority;
};

export type GenerateStructured = <S extends z.ZodType>(request: StructuredRequest<S>) => Promise<z.infer<S>>;

// Efforts that leave room to think less. `low` and `none` have no cheaper fallback.
const ABOVE_LOW: ReadonlySet<string> = new Set(["medium", "high"]);

// Transport errors from the port propagate unchanged; only invalid output is repaired. A reply cut off at the output
// ceiling (C133) is neither: it is retried ONCE at reasoning effort `low`, with the same messages - never with the cut
// reply appended - so the thinking that filled the ceiling is what gets cut, not the answer. Under round-robin the
// retry also lands on the next pool member. The default effort is unchanged (the user's Q16 rule governs it).
export function createStructuredGenerator(llm: LlmPort): GenerateStructured {
  return async ({ schema, system, user, label, temperature, seed, priority }) => {
    const messages: ChatMessage[] = [
      { role: "system", content: system },
      { role: "user", content: user },
    ];
    // Everything a call needs that depends only on WHO is calling lives in config/constants.ts, keyed by the
    // label: temperature (C47), reasoning effort and the runaway cap (C112, C113). The response schema is the
    // validation schema itself, so the shape the provider enforces can never drift from the one checked (C114).
    const profile = LLM_CALL_PROFILE[label];
    const options: ChatOptions = {
      json: true,
      temperature: temperature ?? TEMPERATURE_BY_LABEL[label],
      seed,
      label,
      responseSchema: responseSchemaFor(schema, label),
      ...(priority === undefined ? {} : { priority }),
      ...(profile === undefined ? {} : { reasoningEffort: profile.reasoningEffort }),
      ...(profile?.maxCompletionTokens === undefined ? {} : { maxCompletionTokens: profile.maxCompletionTokens }),
    };
    let lastError = "";
    let current = options;
    let fellBack = false;
    const chat = async (): Promise<string> => {
      try {
        return await llm.chat(messages, current);
      } catch (error) {
        if (!(error instanceof TruncatedOutputError) || fellBack || !ABOVE_LOW.has(current.reasoningEffort ?? "")) {
          throw error;
        }
        fellBack = true;
        current = { ...current, reasoningEffort: "low" };
        return llm.chat(messages, current);
      }
    };

    for (let attempt = 0; attempt <= LLM.MAX_REPAIR_ATTEMPTS; attempt++) {
      const reply = await chat();
      const extracted = extractJson(reply);
      if (extracted.ok) {
        const parsed = schema.safeParse(extracted.value);
        if (parsed.success) return parsed.data;
        lastError = z.prettifyError(parsed.error);
      } else {
        lastError = extracted.error;
      }
      const problem = lastError.slice(0, LLM.REPAIR_ERROR_MAX_CHARS);
      if (reply.length <= LLM.REPAIR_ECHO_MAX_CHARS) {
        messages.push(
          { role: "assistant", content: reply },
          { role: "user", content: `Your reply was invalid:\n${problem}\nReply with only the corrected JSON object.` },
        );
      } else {
        // Too long to quote back without overrunning the provider's per-minute token budget (C133).
        messages.push({
          role: "user",
          content: `Your previous reply (not repeated here) was invalid:\n${problem}\nReply again from the start with only a valid JSON object.`,
        });
      }
    }

    throw new StructuredOutputError(label, lastError);
  };
}
