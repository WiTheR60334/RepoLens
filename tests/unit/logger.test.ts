import { describe, expect, it } from "vitest";

import { createLogger, type LogSink } from "@/server/shared/logger";

function captureLogger(level?: "debug" | "info" | "warn" | "error") {
  const lines: { level: string; entry: Record<string, unknown> }[] = [];
  const sink: LogSink = (lineLevel, line) =>
    lines.push({ level: lineLevel, entry: JSON.parse(line) as Record<string, unknown> });
  const logger = createLogger({
    level,
    sink,
    now: () => new Date("2026-12-17T12:00:00.000Z"),
    bindings: { service: "test" },
  });
  return { logger, lines };
}

describe("createLogger", () => {
  it("writes one JSON object per event with time, level and bindings", () => {
    const { logger, lines } = captureLogger();
    logger.info("repo.indexed", { files: 12 });
    expect(lines).toEqual([
      {
        level: "info",
        entry: {
          service: "test",
          files: 12,
          time: "2026-12-17T12:00:00.000Z",
          level: "info",
          event: "repo.indexed",
        },
      },
    ]);
  });

  it("drops events below the configured level", () => {
    const { logger, lines } = captureLogger("warn");
    logger.debug("a");
    logger.info("b");
    logger.warn("c");
    logger.error("d");
    expect(lines.map((line) => line.entry.event)).toEqual(["c", "d"]);
  });

  it("redacts sensitive keys at any depth", () => {
    const { logger, lines } = captureLogger();
    logger.info("config", {
      databaseUrl: "postgres://u:p@h/db",
      nested: { apiKey: "k", Authorization: "Bearer x", safe: "ok" },
      list: [{ token: "t" }],
      privateKey: "pem",
      webhook_secret: "s",
    });
    const entry = lines[0]?.entry;
    expect(entry).toMatchObject({
      databaseUrl: "[REDACTED]",
      nested: { apiKey: "[REDACTED]", Authorization: "[REDACTED]", safe: "ok" },
      list: [{ token: "[REDACTED]" }],
      privateKey: "[REDACTED]",
      webhook_secret: "[REDACTED]",
    });
  });

  it("writes dates as ISO strings, not empty objects", () => {
    const { logger, lines } = captureLogger();
    logger.warn("demo.rate_limited", {
      resetAt: new Date("2026-12-20T13:00:00.000Z"),
      nested: { at: new Date("invalid") },
    });
    expect(lines[0]?.entry).toMatchObject({
      resetAt: "2026-12-20T13:00:00.000Z",
      nested: { at: "Invalid Date" },
    });
  });

  it("serializes errors as name and message only", () => {
    const { logger, lines } = captureLogger();
    logger.error("failed", { error: new TypeError("boom") });
    expect(lines[0]?.entry.error).toEqual({ name: "TypeError", message: "boom" });
  });

  it("keeps the cause of wrapped errors", () => {
    const { logger, lines } = captureLogger();
    const cause = new Error("connect ECONNREFUSED 127.0.0.1:5432");
    logger.warn("db.down", { error: new Error("Failed query: select 1", { cause }) });
    expect(lines[0]?.entry.error).toEqual({
      name: "Error",
      message: "Failed query: select 1",
      cause: { name: "Error", message: "connect ECONNREFUSED 127.0.0.1:5432" },
    });
  });

  it("does not let fields override the event or level", () => {
    const { logger, lines } = captureLogger();
    logger.info("real", { event: "fake", level: "error" });
    expect(lines[0]?.entry).toMatchObject({ event: "real", level: "info" });
  });
});
