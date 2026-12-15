import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createStructuredGenerator } from "../../../../src/application/llm/structured";
import type { ChatMessage, ChatOptions, LlmPort } from "../../../../src/application/ports/llm.port";
import { TruncatedOutputError } from "../../../../src/domain/errors/truncated-output.error";

const Schema = z.object({ ok: z.literal(true) });

// Each step either answers or hits the output ceiling; every call's messages and options are recorded.
function scripted(steps: ("truncate" | string)[]) {
  const calls: { messages: readonly ChatMessage[]; options: ChatOptions | undefined }[] = [];
  const llm: LlmPort = {
    async chat(messages, options) {
      calls.push({ messages: [...messages], options });
      const step = steps[calls.length - 1];
      if (step === undefined) throw new Error("unexpected extra call");
      if (step === "truncate") throw new TruncatedOutputError(options?.label ?? "x", "m", 3072);
      return step;
    },
  };
  return { llm, calls };
}

describe("structured generator: output ceiling (C133)", () => {
  it("retries a writer reply cut at the ceiling ONCE at effort low, with the same messages and no repair turn", async () => {
    const { llm, calls } = scripted(["truncate", '{"ok":true}']);
    const generate = createStructuredGenerator(llm);
    await expect(generate({ schema: Schema, system: "s", user: "u", label: "writer" })).resolves.toEqual({ ok: true });
    expect(calls.map((c) => c.options?.reasoningEffort)).toEqual(["medium", "low"]);
    // The cut reply is never appended: that growth is what made the old repairs 413.
    expect(calls[1]?.messages).toEqual(calls[0]?.messages);
  });

  it("a second truncation is the node's failure, raised as TruncatedOutputError (no third call)", async () => {
    const { llm, calls } = scripted(["truncate", "truncate"]);
    const generate = createStructuredGenerator(llm);
    await expect(generate({ schema: Schema, system: "s", user: "u", label: "writer" })).rejects.toBeInstanceOf(
      TruncatedOutputError,
    );
    expect(calls).toHaveLength(2);
  });

  it("a call already at low (expand) has no cheaper fallback and fails at once", async () => {
    const { llm, calls } = scripted(["truncate"]);
    const generate = createStructuredGenerator(llm);
    await expect(generate({ schema: Schema, system: "s", user: "u", label: "expand" })).rejects.toBeInstanceOf(
      TruncatedOutputError,
    );
    expect(calls).toHaveLength(1);
  });

  it("the fallback effort is kept for any repair that follows", async () => {
    const { llm, calls } = scripted(["truncate", "not json", '{"ok":true}']);
    const generate = createStructuredGenerator(llm);
    await expect(generate({ schema: Schema, system: "s", user: "u", label: "writer" })).resolves.toEqual({ ok: true });
    expect(calls.map((c) => c.options?.reasoningEffort)).toEqual(["medium", "low", "low"]);
  });

  it("a long invalid reply is not quoted back in the repair turn, so the prompt does not grow past the TPM limit", async () => {
    const long = `{"ok":false,"pad":"${"x".repeat(5_000)}"}`;
    const { llm, calls } = scripted([long, '{"ok":true}']);
    const generate = createStructuredGenerator(llm);
    await expect(generate({ schema: Schema, system: "s", user: "u", label: "writer" })).resolves.toEqual({ ok: true });
    const repair = calls[1]?.messages ?? [];
    expect(repair.some((m) => m.role === "assistant")).toBe(false);
    expect(JSON.stringify(repair).length).toBeLessThan(2_500);
  });

  it("a short invalid reply is still quoted back (the cheap, precise repair)", async () => {
    const { llm, calls } = scripted(['{"ok":false}', '{"ok":true}']);
    const generate = createStructuredGenerator(llm);
    await generate({ schema: Schema, system: "s", user: "u", label: "expand" });
    expect(calls[1]?.messages.some((m) => m.role === "assistant" && m.content === '{"ok":false}')).toBe(true);
  });
});
