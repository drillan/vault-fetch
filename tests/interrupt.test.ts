import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startServer } from "./helpers/check-server.js";
import type { TestServer } from "./helpers/check-server.js";
import { descendantsOf, eventually, stillRunning } from "./helpers/processes.js";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");
const FAKE_MOLI = join(import.meta.dirname, "fixtures", "fake-moli.js");
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const LIMIT = 60_000;

describe("signals sent to the built CLI", () => {
  let server: TestServer;
  let home: string;
  let dest: string;
  let tmp: string;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "vault-fetch-int-"));
    dest = join(home, "dest");
    tmp = join(home, "tmp");
    mkdirSync(dest);
    mkdirSync(tmp);
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  const historyFile = (): string => join(home, ".config", "vault-fetch", "history.jsonl");

  function start(url: string, args: string[] = [], env: Record<string, string> = {}) {
    const child = spawn("node", [CLI, "fetch", url, "--dest", dest, "--raw", ...args], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        TMPDIR: tmp,
        CLOAKBROWSER_CACHE_DIR: join(homedir(), ".cloakbrowser"),
        ...env,
      },
      stdio: "ignore",
    });
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.on("close", (code, signal) => { resolve({ code, signal }); });
    });
    const { pid } = child;
    if (pid === undefined) throw new Error("the CLI did not start");
    return { child, pid, closed };
  }

  function expectNoTrace(): void {
    expect(existsSync(historyFile())).toBe(false);
    expect(readdirSync(dest)).toEqual([]);
  }

  it.each(SIGNALS)("ends by %s during the wait for a bot check, without a record", async (signal) => {
    const { child, pid, closed } = start(`${server.base}/check-forever`, ["--wait-until", "load"]);
    try {
      await eventually(async () => (await descendantsOf(pid)).length > 2, 20_000, "the browser runs");
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const own = await descendantsOf(pid);
      child.kill(signal);
      expect(await closed).toEqual({ code: null, signal });
      await eventually(async () => (await stillRunning(own)).length === 0, 2_000, "the browser is gone");
      expectNoTrace();
      expect(readdirSync(tmp).filter((name) => name.startsWith("playwright"))).toEqual([]);
    } finally {
      child.kill("SIGKILL");
    }
  }, LIMIT);

  it.each(SIGNALS)("ends by %s while the browser starts, and leaves no process", async (signal) => {
    const { child, pid, closed } = start(`${server.base}/silent`);
    try {
      await eventually(async () => (await descendantsOf(pid)).length > 0, 20_000, "the browser was spawned");
      const own = await descendantsOf(pid);
      child.kill(signal);
      expect(await closed).toEqual({ code: null, signal });
      await eventually(async () => (await stillRunning(own)).length === 0, 2_000, "the browser is gone");
      expectNoTrace();
      expect(readdirSync(tmp).filter((name) => name.startsWith("playwright"))).toEqual([]);
    } finally {
      child.kill("SIGKILL");
    }
  }, LIMIT);

  it("ends by the first signal when a second one follows at once", async () => {
    const { child, pid, closed } = start(`${server.base}/silent`);
    try {
      await eventually(async () => (await descendantsOf(pid)).length > 2, 20_000, "the browser runs");
      const own = await descendantsOf(pid);
      child.kill("SIGTERM");
      child.kill("SIGINT");
      const { code, signal } = await closed;
      expect(code).toBeNull();
      // The kernel may deliver two pending signals in either order.
      expect(["SIGTERM", "SIGINT"]).toContain(signal);
      await eventually(async () => (await stillRunning(own)).length === 0, 2_000, "the browser is gone");
      expectNoTrace();
    } finally {
      child.kill("SIGKILL");
    }
  }, LIMIT);

  it.each(SIGNALS)("stops moli and ends by %s while moli starts", async (signal) => {
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "moli"), `#!/bin/sh\nexec node ${JSON.stringify(FAKE_MOLI)} "$@"\n`);
    chmodSync(join(bin, "moli"), 0o755);
    const portFile = join(home, "port");
    const { child, pid, closed } = start(`${server.base}/article`, ["--engine", "moli"], {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      FAKE_MOLI_MODE: "no-cdp",
      FAKE_MOLI_PORTFILE: portFile,
    });
    try {
      await eventually(() => existsSync(portFile), 20_000, "moli runs");
      const own = await descendantsOf(pid);
      expect(own).toHaveLength(1);
      child.kill(signal);
      expect(await closed).toEqual({ code: null, signal });
      expect(await stillRunning(own)).toEqual([]);
      expectNoTrace();
    } finally {
      child.kill("SIGKILL");
    }
  }, LIMIT);

  // Opening a FIFO blocks until someone reads it, which holds the CLI between
  // saving and recording for as long as the test needs.
  it.each(SIGNALS)("keeps the record when %s arrives after the page was saved", async (signal) => {
    mkdirSync(join(home, ".config", "vault-fetch"), { recursive: true });
    execFileSync("mkfifo", [historyFile()]);
    const { child, closed } = start(`${server.base}/article`);
    try {
      await eventually(() => readdirSync(dest).some((name) => name.endsWith(".md")), 20_000, "the page was saved");
      child.kill(signal);
      const record = JSON.parse(execFileSync("timeout", ["5", "cat", historyFile()], { encoding: "utf-8" })) as unknown;
      expect(record).toMatchObject({ result: "ok" });
      expect(await closed).toEqual({ code: null, signal });
      expect(readFileSync(join(dest, readdirSync(dest)[0] ?? ""), "utf-8")).toContain("article");
    } finally {
      child.kill("SIGKILL");
    }
  }, LIMIT);
});
