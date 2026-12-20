import "server-only";

import { LOG_LEVELS, logLevelSchema, type LogLevel } from "@/server/shared/log-level";

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

export type LogSink = (level: LogLevel, line: string) => void;

const REDACTED = "[REDACTED]";

/**
 * Field names whose values are never written to logs. Matching is by key
 * name, case-insensitive, at any depth.
 */
const SENSITIVE_KEY_PATTERN =
  /pass(word)?|secret|token|api[-_]?key|private[-_]?key|authorization|cookie|connection[-_]?string|database[-_]?url/i;

const MAX_DEPTH = 6;

function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return "[Truncated]";
  // Without this a Date is an object with no own keys and logs as {}.
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  }
  if (value instanceof Error) {
    // Driver errors are often wrapped (e.g. Drizzle's "Failed query"); keep
    // the cause so the log says why, without stack traces or bound values.
    return value.cause === undefined
      ? { name: value.name, message: value.message }
      : {
          name: value.name,
          message: value.message,
          cause: redact(value.cause, depth + 1),
        };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : redact(inner, depth + 1),
      ]),
    );
  }
  return value;
}

const defaultSink: LogSink = (level, line) => {
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};

export interface CreateLoggerOptions {
  level?: LogLevel;
  sink?: LogSink;
  now?: () => Date;
  bindings?: LogFields;
}

/** Structured JSON logger: one JSON object per line, secrets redacted. */
export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const minimum = LOG_LEVELS.indexOf(options.level ?? "info");
  const sink = options.sink ?? defaultSink;
  const now = options.now ?? (() => new Date());
  const bindings = options.bindings ?? {};

  const write = (level: LogLevel, event: string, fields?: LogFields) => {
    if (LOG_LEVELS.indexOf(level) < minimum) return;
    const entry = redact({
      ...bindings,
      ...fields,
      time: now().toISOString(),
      level,
      event,
    });
    sink(level, JSON.stringify(entry));
  };

  return {
    debug: (event, fields) => write("debug", event, fields),
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
    error: (event, fields) => write("error", event, fields),
  };
}

/**
 * App-wide logger. It reads LOG_LEVEL directly instead of through
 * getServerEnv() so that it still works when env validation itself fails.
 */
export const logger = createLogger({
  level: logLevelSchema.catch("info").parse(process.env.LOG_LEVEL),
  bindings: { service: "repolens" },
});
