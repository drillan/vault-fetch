import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChallengeError, EngineError, HttpStatusError, NoContentError, OptionError, SelectorError } from "../src/errors.js";
import {
  appendHistory,
  classifyFailure,
  formatHistory,
  parseHostArgument,
  readHistory,
  summarizeHistory,
} from "../src/history.js";
import type { HistoryEntry } from "../src/history.js";

let dir: string;

let bundle: string;

// The bundle lets plain node processes run the TypeScript source without a loader.
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "vault-fetch-history-"));
  bundle = join(dir, "history-bundle.mjs");
  await build({
    entryPoints: [join(import.meta.dirname, "..", "src", "history.ts")],
    outfile: bundle,
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "silent",
  });
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    at: "2026-12-12T01:00:00.000Z",
    host: "example.com",
    engine: "cloakbrowser",
    waitUntil: "networkidle",
    result: "ok",
    chars: 10,
    ...overrides,
  };
}

describe("classifyFailure", () => {
  it("maps an HTTP status", () => {
    expect(classifyFailure(new HttpStatusError("x", 403))).toEqual({ result: "http_error", status: 403 });
  });

  it("maps a bot check with its status", () => {
    expect(classifyFailure(new ChallengeError("http://x", "akamai", 200))).toEqual({
      result: "challenge",
      status: 200,
      challenge: "akamai",
    });
  });

  it("omits the status of a bot check that has none", () => {
    expect(classifyFailure(new ChallengeError("http://x", "cloudflare", null))).toEqual({
      result: "challenge",
      challenge: "cloudflare",
    });
  });

  it("maps a timeout by name, not by class", () => {
    const error = new Error("late");
    error.name = "TimeoutError";
    expect(classifyFailure(error)).toEqual({ result: "timeout" });
  });

  it("maps missing content", () => {
    expect(classifyFailure(new NoContentError("none"))).toEqual({ result: "no_content" });
  });

  it("maps any other error to fetch_error", () => {
    expect(classifyFailure(new Error("ECONNREFUSED"))).toEqual({ result: "fetch_error" });
    expect(classifyFailure("not an error")).toEqual({ result: "fetch_error" });
  });

  it("does not record engine or selector errors", () => {
    expect(classifyFailure(new EngineError("no browser"))).toBeNull();
    expect(classifyFailure(new SelectorError("no match"))).toBeNull();
    expect(classifyFailure(new OptionError("--raw cannot be used with PDF URLs."))).toBeNull();
  });
});

describe("appendHistory", () => {
  it("creates the directory and a file readable by the owner only", () => {
    const path = join(dir, "new", "nested", "history.jsonl");
    appendHistory(path, entry());
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf-8")).toBe(`${JSON.stringify(entry())}\n`);
  });

  it("adds one line and keeps the mode of an existing file", () => {
    const path = join(dir, "existing.jsonl");
    writeFileSync(path, `${JSON.stringify(entry())}\n`);
    chmodSync(path, 0o644);
    appendHistory(path, entry({ host: "b.example" }));
    expect(readFileSync(path, "utf-8").split("\n")).toHaveLength(3);
    expect(statSync(path).mode & 0o777).toBe(0o644);
  });

  it("throws when the file cannot be written", () => {
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "");
    expect(() => { appendHistory(join(blocker, "history.jsonl"), entry()); }).toThrow();
  });

  it("keeps every line intact when 10 processes append 100 records each", async () => {
    const worker = join(dir, "worker.mjs");
    writeFileSync(
      worker,
      `import { appendHistory } from ${JSON.stringify(bundle)};
const [path, id] = process.argv.slice(2);
for (let i = 0; i < 100; i++) {
  appendHistory(path, { at: "2026-12-12T01:00:00.000Z", host: "w" + id + ".example", engine: "moli",
    waitUntil: "load", result: "ok", chars: i });
}`,
    );
    const path = join(dir, "concurrent.jsonl");
    await Promise.all(
      Array.from({ length: 10 }, (_, id) =>
        new Promise<void>((resolve, reject) => {
          const child = spawn("node", [worker, path, String(id)], { stdio: "inherit" });
          child.on("error", reject);
          child.on("close", (code) => {
            if (code === 0) resolve();
            else reject(new Error(`worker exited with ${String(code)}`));
          });
        }),
      ),
    );
    expect(readHistory(path)).toHaveLength(1000);
  }, 60_000);
});

describe("readHistory", () => {
  it("returns an empty array for a missing file", () => {
    expect(readHistory(join(dir, "absent.jsonl"))).toEqual([]);
  });

  it("throws when the file cannot be read instead of reporting no history", () => {
    const blocker = join(dir, "plain-file");
    writeFileSync(blocker, "");
    expect(() => readHistory(join(blocker, "history.jsonl"))).toThrow(/ENOTDIR/);
  });

  it("names the line of a broken record", () => {
    const path = join(dir, "broken.jsonl");
    writeFileSync(path, `${JSON.stringify(entry())}\n{not json\n`);
    expect(() => readHistory(path)).toThrow(/line 2/);
  });

  it("rejects valid JSON without required fields", () => {
    const path = join(dir, "missing-field.jsonl");
    writeFileSync(path, `${JSON.stringify({ at: "x", host: "h" })}\n`);
    expect(() => readHistory(path)).toThrow(/line 1/);
  });

  it("rejects an unknown result", () => {
    const path = join(dir, "unknown-result.jsonl");
    writeFileSync(path, `${JSON.stringify(entry())}\n${JSON.stringify({ ...entry(), result: "weird" })}\n`);
    expect(() => readHistory(path)).toThrow(/line 2/);
  });

  it("reads back what was appended", () => {
    const path = join(dir, "roundtrip.jsonl");
    const written = [entry(), entry({ result: "http_error", status: 404, chars: undefined })];
    for (const item of written) appendHistory(path, item);
    expect(readHistory(path)).toEqual(written.map((item) => JSON.parse(JSON.stringify(item)) as HistoryEntry));
  });
});

describe("summarizeHistory", () => {
  const entries = [
    entry({ host: "www.spglobal.com", engine: "moli", at: "2026-12-10T00:00:00.000Z" }),
    entry({ host: "www.spglobal.com", engine: "moli", at: "2026-12-12T00:00:00.000Z", chars: 8412 }),
    entry({ host: "www.spglobal.com", engine: "moli", at: "2026-12-11T00:00:00.000Z", result: "timeout", chars: undefined }),
    entry({ host: "www.spglobal.com", engine: "cloakbrowser", result: "http_error", status: 403, chars: undefined }),
    entry({ host: "spglobal.com", engine: "cloakbrowser" }),
  ];

  it("matches the host exactly", () => {
    const summaries = summarizeHistory(entries, "spglobal.com");
    expect(summaries.map((summary) => summary.host)).toEqual(["spglobal.com"]);
  });

  it("counts ok and failures per host and engine, sorted by host then engine", () => {
    const summaries = summarizeHistory(entries);
    expect(summaries.map((s) => [s.host, s.engine, s.ok, s.fail])).toEqual([
      ["spglobal.com", "cloakbrowser", 1, 0],
      ["www.spglobal.com", "cloakbrowser", 0, 1],
      ["www.spglobal.com", "moli", 2, 1],
    ]);
  });

  it("takes the newest record as last, whatever the file order", () => {
    const moli = summarizeHistory(entries, "www.spglobal.com").find((s) => s.engine === "moli");
    expect(moli?.last.chars).toBe(8412);
  });
});

describe("formatHistory", () => {
  it("matches the layout of the design example", () => {
    const text = spawnNodeSync(
      `import { formatHistory, summarizeHistory } from ${JSON.stringify(bundle)};
const base = { at: "2026-12-12T01:00:00.000Z", host: "www.spglobal.com", waitUntil: "networkidle" };
console.log(formatHistory(summarizeHistory([
  { ...base, engine: "cloakbrowser", result: "http_error", status: 403 },
  { ...base, engine: "moli", result: "ok", chars: 8412 },
])));`,
      { TZ: "Asia/Tokyo" },
    );
    expect(text.trimEnd()).toBe(
      [
        "HOST              ENGINE        OK  FAIL  LAST        LAST RESULT",
        "www.spglobal.com  cloakbrowser   0     1  2026-12-12  http_error 403 (networkidle)",
        "www.spglobal.com  moli           1     0  2026-12-12  ok 8,412 chars (networkidle)",
      ].join("\n"),
    );
  });

  it("uses thousands separators for counts", () => {
    const many = Array.from({ length: 1234 }, () => entry());
    expect(formatHistory(summarizeHistory(many))).toContain(" 1,234     0  ");
  });

  it("describes bot checks and timeouts", () => {
    const text = formatHistory(
      summarizeHistory([
        entry({ host: "a.example", result: "challenge", challenge: "akamai", status: 200, chars: undefined }),
        entry({ host: "b.example", result: "timeout", chars: undefined }),
      ]),
    );
    expect(text).toContain("challenge akamai 200 (networkidle)");
    expect(text).toContain("timeout (networkidle)");
  });

  it("shows the date in the local time zone", () => {
    const text = spawnNodeSync(
      `import { formatHistory, summarizeHistory } from ${JSON.stringify(bundle)};
console.log(formatHistory(summarizeHistory([{ at: "2026-12-11T15:30:00Z", host: "h.example", engine: "moli",
  waitUntil: "load", result: "ok", chars: 1 }])));`,
      { TZ: "Asia/Tokyo" },
    );
    expect(text).toContain("2026-12-12");
  });
});

describe("parseHostArgument", () => {
  it("lowercases the host", () => {
    expect(parseHostArgument("WWW.Example.COM")).toBe("www.example.com");
  });

  it("converts to the form that records use", () => {
    expect(parseHostArgument("例え.テスト")).toBe("xn--r8jz45g.xn--zckzah");
  });

  it("rejects URLs", () => {
    expect(() => parseHostArgument("https://example.com/a")).toThrow("Specify a hostname, not a URL");
    expect(() => parseHostArgument("example.com/a")).toThrow("Specify a hostname, not a URL");
  });
});


function spawnNodeSync(source: string, env: Record<string, string>): string {
  const script = join(dir, `inline-${String(Math.random()).slice(2)}.mjs`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(script, source);
  const result = spawnSync("node", [script], { encoding: "utf-8", env: { PATH: process.env.PATH ?? "", ...env } });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
}
