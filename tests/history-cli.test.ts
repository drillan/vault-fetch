import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startServer } from "./helpers/check-server.js";
import type { TestServer } from "./helpers/check-server.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

describe("fetch history in the built CLI", () => {
  let server: TestServer;
  let home: string;
  let dest: string;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "vault-fetch-hist-home-"));
    dest = mkdtempSync(join(tmpdir(), "vault-fetch-hist-dest-"));
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(dest, { recursive: true, force: true });
  });

  const historyFile = (): string => join(home, ".config", "vault-fetch", "history.jsonl");

  function records(): Record<string, unknown>[] {
    if (!existsSync(historyFile())) return [];
    return readFileSync(historyFile(), "utf-8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  // Async because the test server lives in this process; a blocking spawn would stall it.
  function run(args: string[]): Promise<Run> {
    const child = spawn("node", [CLI, ...args], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        CLOAKBROWSER_CACHE_DIR: join(homedir(), ".cloakbrowser"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    return new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => { resolve({ code, stdout, stderr }); });
    });
  }

  const fetchArgs = (path: string, ...extra: string[]): string[] => [
    "fetch", `${server.base}${path}`, "--dest", dest, "--timeout", "20", ...extra,
  ];

  it("records a successful dry run with the Markdown length", async () => {
    const result = await run(fetchArgs("/article", "--raw", "--dry-run"));
    expect(result.code).toBe(0);
    const markdown = result.stdout.slice(result.stdout.indexOf("\n---\n\n") + "\n---\n\n".length).replace(/\n$/, "");
    expect(records()).toEqual([
      expect.objectContaining({
        host: "127.0.0.1",
        engine: "cloakbrowser",
        waitUntil: "networkidle",
        result: "ok",
        chars: markdown.length,
      }),
    ]);
    expect(records()[0]).not.toHaveProperty("status");
  }, 60_000);

  it("records an HTTP error without the path or query", async () => {
    const result = await run(fetchArgs("/secret-path?token=abc", "--dry-run"));
    expect(result.code).toBe(1);
    expect(records()).toEqual([expect.objectContaining({ result: "http_error", status: 404 })]);
    const text = readFileSync(historyFile(), "utf-8");
    expect(text).not.toContain("secret-path");
    expect(text).not.toContain("abc");
  }, 60_000);

  const unrecorded: [string, (base: string, destDir: string) => string[], string][] = [
    ["a selector that matches nothing", (base, d) => ["fetch", `${base}/article`, "--dest", d, "--selector", "#nothing", "--dry-run"], "Selector not found: #nothing"],
    ["a selector with bad syntax", (base, d) => ["fetch", `${base}/article`, "--dest", d, "--selector", "[", "--dry-run"], "while parsing css selector \"[\""],
    ["a URL that cannot be parsed", (_base, d) => ["fetch", "not a url", "--dest", d, "--dry-run"], "Invalid URL: not a url"],
    ["a missing destination", (base, d) => ["fetch", `${base}/article`, "--dest", join(d, "missing")], "Destination directory does not exist"],
    ["moli with --headed", (base, d) => ["fetch", `${base}/article`, "--dest", d, "--engine", "moli", "--headed", "--dry-run"], "moli engine cannot show a browser window"],
    ["--raw with a PDF", (base, d) => ["fetch", `${base}/attached.pdf`, "--dest", d, "--raw", "--dry-run"], "--raw cannot be used with PDF URLs."],
    ["--selector with a PDF", (base, d) => ["fetch", `${base}/attached.pdf`, "--dest", d, "--selector", "p", "--dry-run"], "--selector cannot be used with PDF URLs."],
  ];

  it.each(unrecorded)("does not record %s", async (_label, makeArgs, text) => {
    const result = await run([...makeArgs(server.base, dest), "--timeout", "20"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(text);
    expect(records()).toEqual([]);
  }, 60_000);

  it("does not record a saved session that cannot be read", async () => {
    mkdirSync(join(home, ".config", "vault-fetch", "sessions", "127.0.0.1.json"), { recursive: true });
    const result = await run(fetchArgs("/article", "--dry-run"));
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/Cannot read the saved session .*127\.0\.0\.1\.json/);
    expect(records()).toEqual([]);
  }, 60_000);

  it("fetches a file: URL but does not record it", async () => {
    const page = join(dest, "page.html");
    writeFileSync(page, "<html><head><title>t</title></head><body><p>local text</p></body></html>");
    const result = await run(["fetch", `file://${page}`, "--dest", dest, "--raw", "--dry-run", "--timeout", "20"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("local text");
    expect(records()).toEqual([]);
  }, 60_000);

  it("delivers a large dry-run output through a slow pipe when the history write fails", async () => {
    mkdirSync(historyFile(), { recursive: true });
    const child = spawn("node", [CLI, ...fetchArgs("/big", "--raw", "--dry-run")], {
      env: { PATH: process.env.PATH ?? "", HOME: home, CLOAKBROWSER_CACHE_DIR: join(homedir(), ".cloakbrowser") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let length = 0;
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.stdout.pause();
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    child.stdout.on("data", (chunk: Buffer) => { length += chunk.length; });
    child.stdout.resume();
    const code = await new Promise<number | null>((resolve) => { child.on("close", resolve); });
    expect(code).toBe(1);
    expect(stderr).toContain("history.jsonl");
    expect(length).toBeGreaterThan(2_000_000);
  }, 60_000);

  it("records ok and exits 1 when saving fails", async () => {
    const blocker = join(dest, "file");
    writeFileSync(blocker, "");
    const result = await run(["fetch", `${server.base}/article`, "--raw", "--dest", blocker, "--timeout", "20"]);
    expect(result.code).toBe(1);
    expect(records()).toEqual([expect.objectContaining({ result: "ok" })]);
  }, 60_000);

  it("keeps the saved Markdown and exits 1 when the history cannot be written", async () => {
    mkdirSync(historyFile(), { recursive: true });
    const result = await run(fetchArgs("/article", "--raw"));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Saved:");
    expect(result.stderr).toMatch(/Error: .*history\.jsonl/);
    expect(readdirSync(dest).filter((name) => name.endsWith(".md"))).toHaveLength(1);
  }, 60_000);

  it("prints both errors, the fetch error first, when both fail", async () => {
    mkdirSync(historyFile(), { recursive: true });
    const result = await run(fetchArgs("/missing", "--dry-run"));
    expect(result.code).toBe(1);
    const errors = result.stderr.split("\n").filter((line) => line.startsWith("Error:"));
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("HTTP 404");
    expect(errors[1]).toContain("history.jsonl");
  }, 60_000);

  it("prints the table of history to stdout without changing the file", async () => {
    await run(fetchArgs("/article", "--raw", "--dry-run"));
    const before = readFileSync(historyFile(), "utf-8");
    const result = await run(["history"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("HOST");
    expect(result.stdout).toContain("127.0.0.1");
    expect(readFileSync(historyFile(), "utf-8")).toBe(before);
  }, 60_000);

  it("filters by host and rejects a URL", async () => {
    await run(fetchArgs("/article", "--raw", "--dry-run"));
    const other = await run(["history", "example.org"]);
    expect(other.code).toBe(0);
    expect(other.stdout).toBe("");
    expect(other.stderr).toContain("No history");
    const url = await run(["history", "https://example.org/a"]);
    expect(url.code).toBe(1);
    expect(url.stderr).toContain("Specify a hostname, not a URL");
  }, 60_000);

  it("reports no history on stderr and exits 0", async () => {
    const result = await run(["history"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("No history");
  }, 60_000);

  it("reports a broken line with exit 1", async () => {
    mkdirSync(join(home, ".config", "vault-fetch"), { recursive: true });
    writeFileSync(historyFile(), "{broken\n");
    const result = await run(["history"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("line 1");
  }, 60_000);
});
