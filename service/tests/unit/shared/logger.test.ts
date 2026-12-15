import { describe, expect, it } from "vitest";
import { createLogger, type LogLevel } from "../../../src/shared/logger";

function capture(level: LogLevel) {
  const lines: { level: LogLevel; entry: Record<string, unknown> }[] = [];
  const logger = createLogger({
    level,
    write: (entryLevel, line) => lines.push({ level: entryLevel, entry: JSON.parse(line) }),
  });
  return { logger, lines };
}

describe("createLogger", () => {
  it("drops entries below the configured level", () => {
    const { logger, lines } = capture("warn");
    logger.info("ignored");
    logger.warn("kept");
    logger.error("kept too");
    expect(lines.map((l) => l.entry.msg)).toEqual(["kept", "kept too"]);
  });

  it("writes one JSON object with time, level, msg and context", () => {
    const { logger, lines } = capture("debug");
    logger.debug("hello", { runId: "r1" });
    expect(lines[0]?.entry).toMatchObject({ level: "debug", msg: "hello", runId: "r1" });
    expect(typeof lines[0]?.entry.time).toBe("string");
  });

  it("redacts secret-looking keys", () => {
    const { logger, lines } = capture("info");
    logger.info("config", { LLM_API_KEY: "sk-live", secretValue: "x", authorization: "Bearer y", model: "m" });
    expect(lines[0]?.entry).toMatchObject({
      LLM_API_KEY: "[redacted]",
      secretValue: "[redacted]",
      authorization: "[redacted]",
      model: "m",
    });
    expect(JSON.stringify(lines[0]?.entry)).not.toContain("sk-live");
  });

  it("serializes errors", () => {
    const { logger, lines } = capture("info");
    logger.error("boom", { err: new Error("bad") });
    expect(lines[0]?.entry.err).toMatchObject({ name: "Error", message: "bad" });
  });

  it("redacts configured secrets by VALUE: nested, in error messages, causes and the message itself (11S)", () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "info", secrets: ["gsk_live_123"], write: (_l, line) => lines.push(line) });
    const err = new Error("401 for key gsk_live_123", { cause: new Error("echo gsk_live_123") });
    logger.error("failed with gsk_live_123", {
      err,
      request: { headers: { "x-custom": "gsk_live_123" } },
      list: ["gsk_live_123"],
    });
    expect(lines[0]).not.toContain("gsk_live_123");
    const entry = JSON.parse(lines[0] ?? "{}");
    expect(entry.msg).toBe("failed with [redacted]");
    expect(entry.err.message).toBe("401 for key [redacted]");
    expect(entry.err.cause.message).toBe("echo [redacted]");
    expect(entry.request.headers["x-custom"]).toBe("[redacted]");
    expect(entry.list).toEqual(["[redacted]"]);
  });

  it("keeps COUNTS under credential-like names (C133: completionTokens was hidden), hides text and objects", () => {
    const { logger, lines } = capture("info");
    logger.warn("truncated", { completionTokens: 2048, promptTokens: 900, keyCount: 2, apiKey: "x", tokens: { a: 1 } });
    expect(lines[0]?.entry).toMatchObject({
      completionTokens: 2048,
      promptTokens: 900,
      keyCount: 2,
      apiKey: "[redacted]",
      tokens: "[redacted]",
    });
  });

  it("survives circular and very deep values", () => {
    const { logger, lines } = capture("info");
    const loop: Record<string, unknown> = { name: "loop" };
    loop.self = loop;
    const root: Record<string, unknown> = {};
    let deep = root;
    for (let i = 0; i < 20; i += 1) {
      const child: Record<string, unknown> = {};
      deep.child = child;
      deep = child;
    }
    logger.info("odd", { loop, root });
    expect(lines[0]?.entry.loop).toEqual({ name: "loop", self: "[circular]" });
    expect(JSON.stringify(lines[0]?.entry.root)).toContain("[truncated]");
  });
});
