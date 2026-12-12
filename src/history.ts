import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getConfigDir } from "./paths.js";
import { isEngineName } from "./engines/types.js";
import type { EngineName } from "./engines/types.js";
import {
  ChallengeError,
  EngineError,
  HttpStatusError,
  NoContentError,
  OptionError,
  SelectorError,
  SessionError,
  errorText,
} from "./errors.js";
import { CHALLENGE_KINDS, WAIT_UNTIL_OPTIONS } from "./types.js";
import type { ChallengeKind, WaitUntilOption } from "./types.js";

const RESULTS = ["ok", "http_error", "challenge", "timeout", "no_content", "fetch_error"] as const;
export type HistoryResult = (typeof RESULTS)[number];

export interface HistoryEntry {
  at: string;
  host: string;
  engine: EngineName;
  waitUntil: WaitUntilOption;
  result: HistoryResult;
  status?: number;
  chars?: number;
  challenge?: ChallengeKind;
}

export type Outcome = Pick<HistoryEntry, "result" | "status" | "chars" | "challenge">;

export interface HistorySummary {
  host: string;
  engine: EngineName;
  ok: number;
  fail: number;
  last: HistoryEntry;
}

export function getHistoryPath(): string {
  return join(getConfigDir(), "history.jsonl");
}

/**
 * Decides from the error's type, never its text. null means the failure says
 * nothing about the site and engine, so it is not recorded.
 */
export function classifyFailure(error: unknown): Outcome | null {
  if (
    error instanceof EngineError ||
    error instanceof SelectorError ||
    error instanceof SessionError ||
    error instanceof OptionError
  ) {
    return null;
  }
  if (error instanceof HttpStatusError) return { result: "http_error", status: error.status };
  if (error instanceof ChallengeError) {
    return error.status === null
      ? { result: "challenge", challenge: error.kind }
      : { result: "challenge", status: error.status, challenge: error.kind };
  }
  // A timeout may come from another copy of playwright-core, so instanceof cannot be used.
  if (error instanceof Error && error.name === "TimeoutError") return { result: "timeout" };
  if (error instanceof NoContentError) return { result: "no_content" };
  return { result: "fetch_error" };
}

export function appendHistory(path: string, entry: HistoryEntry): void {
  mkdirSync(dirname(path), { recursive: true });
  // One call with the newline included: separate writes could interleave between processes.
  appendFileSync(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function parseEntry(value: unknown): HistoryEntry {
  if (typeof value !== "object" || value === null) throw new Error("not an object");
  const record = value as Record<string, unknown>;
  if (typeof record.at !== "string" || Number.isNaN(Date.parse(record.at))) throw new Error("invalid at");
  if (typeof record.host !== "string") throw new Error("invalid host");
  if (!isEngineName(record.engine)) throw new Error("invalid engine");
  if (!isOneOf(WAIT_UNTIL_OPTIONS, record.waitUntil)) throw new Error("invalid waitUntil");
  if (!isOneOf(RESULTS, record.result)) throw new Error("invalid result");
  if (record.status !== undefined && typeof record.status !== "number") throw new Error("invalid status");
  if (record.chars !== undefined && typeof record.chars !== "number") throw new Error("invalid chars");
  if (record.challenge !== undefined && !isOneOf(CHALLENGE_KINDS, record.challenge)) {
    throw new Error("invalid challenge");
  }
  return record as unknown as HistoryEntry;
}

export function readHistory(path: string): HistoryEntry[] {
  let content: string;
  try {
    content = readFileSync(path, "utf-8");
  } catch (error) {
    // Only a missing file means "no history"; existsSync would hide unreadable ones too.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line, index) => {
    try {
      return parseEntry(JSON.parse(line));
    } catch (error) {
      throw new Error(`Cannot read history at line ${index + 1}: ${errorText(error)}`, { cause: error });
    }
  });
}

export function summarizeHistory(entries: HistoryEntry[], host?: string): HistorySummary[] {
  const groups = new Map<string, HistorySummary>();
  for (const entry of entries) {
    if (host !== undefined && entry.host !== host) continue;
    const key = `${entry.host}\n${entry.engine}`;
    const summary = groups.get(key) ?? { host: entry.host, engine: entry.engine, ok: 0, fail: 0, last: entry };
    if (entry.result === "ok") summary.ok += 1;
    else summary.fail += 1;
    if (Date.parse(entry.at) >= Date.parse(summary.last.at)) summary.last = entry;
    groups.set(key, summary);
  }
  return [...groups.values()].sort(
    (a, b) => compare(a.host, b.host) || compare(a.engine, b.engine),
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function localDate(at: string): string {
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function describeLast(entry: HistoryEntry): string {
  const parts: string[] = [entry.result];
  if (entry.challenge !== undefined) parts.push(entry.challenge);
  if (entry.status !== undefined) parts.push(String(entry.status));
  if (entry.chars !== undefined) parts.push(`${entry.chars.toLocaleString("en-US")} chars`);
  return `${parts.join(" ")} (${entry.waitUntil})`;
}

export function formatHistory(summaries: HistorySummary[]): string {
  const rows = summaries.map((summary) => [
    summary.host,
    summary.engine,
    summary.ok.toLocaleString("en-US"),
    summary.fail.toLocaleString("en-US"),
    localDate(summary.last.at),
    describeLast(summary.last),
  ]);
  const header = ["HOST", "ENGINE", "OK", "FAIL", "LAST", "LAST RESULT"];
  const widths = header.map((name, column) =>
    Math.max(name.length, ...rows.map((row) => (row[column] ?? "").length)),
  );
  const rightAligned = new Set([2, 3]);
  const render = (row: string[]): string =>
    row
      .map((cell, column) => {
        if (column === row.length - 1) return cell;
        const width = widths[column] ?? 0;
        return rightAligned.has(column) ? cell.padStart(width) : cell.padEnd(width);
      })
      .join("  ");
  return [render(header), ...rows.map(render)].join("\n");
}

export function parseHostArgument(value: string): string {
  if (/[/?#@\\]/.test(value)) throw new Error("Specify a hostname, not a URL");
  if (!URL.canParse(`http://${value}`)) throw new Error(`Invalid hostname: ${value}`);
  return new URL(`http://${value}`).hostname;
}
