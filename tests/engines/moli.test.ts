import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { connectOverCDP } = vi.hoisted(() => ({ connectOverCDP: vi.fn() }));
vi.mock("playwright-core", () => ({ chromium: { connectOverCDP } }));

import { launchMoli, moli, moliArgs } from "../../src/engines/moli.js";
import { EngineError } from "../../src/errors.js";

const FAKE_MOLI = join(import.meta.dirname, "..", "fixtures", "fake-moli.js");
const CLI = join(import.meta.dirname, "..", "..", "dist", "cli.js");
const OPTIONS = { headless: true, loadResources: false };

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("moliArgs", () => {
  it("serves on loopback with an OS-assigned port and lazy layout", () => {
    expect(moliArgs(false)).toEqual([
      "serve", "--host", "127.0.0.1", "--port", "0", "--log-level", "info", "--lazy",
    ]);
  });

  it("adds --resource when resources are loaded", () => {
    expect(moliArgs(true)).toEqual([
      "serve", "--host", "127.0.0.1", "--port", "0", "--log-level", "info", "--lazy", "--resource",
    ]);
  });
});

describe("moli engine", () => {
  let dir: string;
  let pidFile: string;
  let portFile: string;
  const savedPath = process.env.PATH;

  function installFakeMoli(): void {
    const script = join(dir, "moli");
    writeFileSync(script, `#!/bin/sh\nexec node ${JSON.stringify(FAKE_MOLI)} "$@"\n`);
    chmodSync(script, 0o755);
    process.env.PATH = `${dir}${delimiter}${savedPath ?? ""}`;
  }

  function fakePid(): number {
    return Number(readFileSync(pidFile, "utf-8"));
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "vault-fetch-moli-"));
    pidFile = join(dir, "pid");
    portFile = join(dir, "port");
    process.env.FAKE_MOLI_PIDFILE = pidFile;
    process.env.FAKE_MOLI_PORTFILE = portFile;
    connectOverCDP.mockReset();
  });

  afterEach(() => {
    process.env.PATH = savedPath;
    delete process.env.FAKE_MOLI_MODE;
    delete process.env.FAKE_MOLI_VERSION;
    delete process.env.FAKE_MOLI_PIDFILE;
    delete process.env.FAKE_MOLI_PORTFILE;
    if (existsSync(pidFile)) {
      const pid = fakePid();
      if (isAlive(pid)) process.kill(pid, "SIGKILL");
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("cannot show a window and cannot read a PDF body", () => {
    expect(moli.name).toBe("moli");
    expect(moli.supportsHeaded).toBe(false);
    expect(moli.canReadPdfBody).toBe(false);
  });

  it("reports a missing moli command with the project URL", async () => {
    process.env.PATH = dir;
    const before = process.listenerCount("exit");
    const error = await moli.launch(OPTIONS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(process.listenerCount("exit")).toBe(before);
    expect((error as Error).message).toContain("moli");
    expect((error as Error).message).toContain("https://github.com/lexmount/moli");
  }, 60_000);

  it("reports the output of a moli that exits at startup, without waiting for the limit", async () => {
    installFakeMoli();
    process.env.FAKE_MOLI_MODE = "exit";
    const started = Date.now();
    const error = await moli.launch(OPTIONS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect((error as Error).message).toContain("boom");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 60_000);

  it("fails and leaves no process when moli never answers", async () => {
    installFakeMoli();
    process.env.FAKE_MOLI_MODE = "silent";
    const error = await launchMoli(OPTIONS, 1_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect((error as Error).message).toContain("did not report its port");
    expect(isAlive(fakePid())).toBe(false);
  }, 60_000);

  it("fails within the limit when the CDP connection never answers, and leaves no process", async () => {
    installFakeMoli();
    process.env.FAKE_MOLI_MODE = "no-cdp";
    connectOverCDP.mockReturnValue(new Promise(() => undefined));
    const started = Date.now();
    const error = await launchMoli(OPTIONS, 1_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(isAlive(fakePid())).toBe(false);
  }, 60_000);

  it("leaves no process when the CDP connection is refused, and keeps the reason", async () => {
    installFakeMoli();
    process.env.FAKE_MOLI_MODE = "ok";
    connectOverCDP.mockRejectedValue(new Error("handshake refused"));
    const error = await launchMoli(OPTIONS, 5_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect((error as Error).message).toContain("handshake refused");
    expect(isAlive(fakePid())).toBe(false);
  }, 60_000);

  it("connects to the port it started moli on and stops moli on close", async () => {
    installFakeMoli();
    process.env.FAKE_MOLI_MODE = "ok";
    const browserClose = vi.fn().mockResolvedValue(undefined);
    connectOverCDP.mockResolvedValue({ close: browserClose });
    const launched = await moli.launch(OPTIONS);
    const pid = fakePid();
    expect(isAlive(pid)).toBe(true);
    const port = readFileSync(portFile, "utf-8");
    expect(port).not.toBe("9222");
    expect(connectOverCDP.mock.calls[0]?.[0]).toBe(`ws://127.0.0.1:${port}/devtools/browser/fake`);
    await launched.close();
    expect(browserClose).toHaveBeenCalledOnce();
    expect(isAlive(pid)).toBe(false);
  }, 60_000);

  it("asks moli itself for its address when the environment names a proxy", async () => {
    installFakeMoli();
    const dead = "http://127.0.0.1:1";
    for (const name of ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]) vi.stubEnv(name, dead);
    vi.stubEnv("NODE_USE_ENV_PROXY", "1");
    connectOverCDP.mockResolvedValue({ close: vi.fn().mockResolvedValue(undefined) });
    try {
      const launched = await moli.launch(OPTIONS);
      expect(connectOverCDP.mock.calls[0]?.[0]).toMatch(/^ws:\/\/127\.0\.0\.1:/);
      await launched.close();
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);

  it.each([
    ["an error status", "500 {}", "HTTP 500"],
    ["something that is not JSON", "200 <html>", "not JSON"],
    ["no address", "200 {}", "undefined"],
    ["another host", '200 {"webSocketDebuggerUrl":"ws://192.0.2.1:PORT/x"}', "192.0.2.1"],
    ["another port", '200 {"webSocketDebuggerUrl":"ws://127.0.0.1:1/x"}', "ws://127.0.0.1:1/x"],
    ["another protocol", '200 {"webSocketDebuggerUrl":"http://127.0.0.1:PORT/x"}', "http://127.0.0.1"],
  ])("refuses to connect when moli answers with %s", async (_label, answer, text) => {
    installFakeMoli();
    process.env.FAKE_MOLI_VERSION = answer;
    const error = await moli.launch(OPTIONS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect((error as Error).message).toContain(text);
    expect(connectOverCDP).not.toHaveBeenCalled();
    expect(isAlive(fakePid())).toBe(false);
  }, 60_000);

  it("gives up within the limit when moli does not answer the request for its address", async () => {
    installFakeMoli();
    process.env.FAKE_MOLI_VERSION = "silent";
    const started = Date.now();
    const error = await launchMoli(OPTIONS, 1_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(connectOverCDP).not.toHaveBeenCalled();
    expect(isAlive(fakePid())).toBe(false);
  }, 60_000);

  it("stops moli even when browser.close() fails, and reports that failure", async () => {
    installFakeMoli();
    process.env.FAKE_MOLI_MODE = "ok";
    connectOverCDP.mockResolvedValue({ close: vi.fn().mockRejectedValue(new Error("close broke")) });
    const launched = await moli.launch(OPTIONS);
    const pid = fakePid();
    const error = await launched.close().catch((e: unknown) => e);
    expect((error as Error).message).toContain("close broke");
    expect(isAlive(pid)).toBe(false);
  }, 60_000);

  it("keeps moli's output when it dies while the CDP connection is being made", async () => {
    installFakeMoli();
    process.env.FAKE_MOLI_MODE = "panic";
    connectOverCDP.mockReturnValue(new Promise(() => undefined));
    const started = Date.now();
    const error = await launchMoli(OPTIONS, 10_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect((error as Error).message).toContain("panic-in-connect");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 60_000);

  it("bounds browser.close() on a frozen moli, still stops moli and reports the timeout", async () => {
    installFakeMoli();
    process.env.FAKE_MOLI_MODE = "ok";
    connectOverCDP.mockResolvedValue({ close: vi.fn().mockReturnValue(new Promise(() => undefined)) });
    const launched = await launchMoli(OPTIONS, 10_000, 500);
    const pid = fakePid();
    const started = Date.now();
    const error = await launched.close().catch((e: unknown) => e);
    expect((error as Error).message).toContain("browser.close() did not finish within 500 ms");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(isAlive(pid)).toBe(false);
  }, 60_000);

  it("removes its exit listener once moli is stopped", async () => {
    installFakeMoli();
    process.env.FAKE_MOLI_MODE = "ok";
    connectOverCDP.mockResolvedValue({ close: vi.fn().mockResolvedValue(undefined) });
    const before = process.listenerCount("exit");
    const launched = await moli.launch(OPTIONS);
    expect(process.listenerCount("exit")).toBe(before + 1);
    await launched.close();
    expect(process.listenerCount("exit")).toBe(before);
  }, 60_000);

  it("stops moli and dies by SIGTERM when the CLI is terminated during startup", async () => {
    installFakeMoli();
    const child = spawn("node", [CLI, "fetch", "http://127.0.0.1:1/", "--engine", "moli", "--dry-run", "--dest", dir], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        CLOAKBROWSER_CACHE_DIR: join(homedir(), ".cloakbrowser"),
        FAKE_MOLI_MODE: "no-cdp",
        FAKE_MOLI_PIDFILE: pidFile,
        FAKE_MOLI_PORTFILE: portFile,
      },
      stdio: "ignore",
    });
    const exited = new Promise<string | null>((resolve) => {
      child.on("exit", (_code, signal) => { resolve(signal); });
    });
    try {
      await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf-8") !== "", 20_000);
      const pid = fakePid();
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      child.kill("SIGTERM");
      expect(await exited).toBe("SIGTERM");
      expect(isAlive(pid)).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }, 60_000);

  it("waits while moli ignores SIGTERM, and a second signal kills moli at once", async () => {
    installFakeMoli();
    const child = spawn("node", [CLI, "fetch", "http://127.0.0.1:1/", "--engine", "moli", "--dry-run", "--dest", dir], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        CLOAKBROWSER_CACHE_DIR: join(homedir(), ".cloakbrowser"),
        FAKE_MOLI_MODE: "ignore-term",
        FAKE_MOLI_PIDFILE: pidFile,
        FAKE_MOLI_PORTFILE: portFile,
      },
      stdio: "ignore",
    });
    const exited = new Promise<string | null>((resolve) => {
      child.on("exit", (_code, signal) => { resolve(signal); });
    });
    try {
      await waitFor(() => existsSync(portFile) && readFileSync(portFile, "utf-8") !== "", 20_000);
      const pid = fakePid();
      await new Promise((resolve) => setTimeout(resolve, 500));
      child.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(child.exitCode === null && child.signalCode === null).toBe(true);
      expect(isAlive(pid)).toBe(true);
      const second = Date.now();
      child.kill("SIGTERM");
      expect(await exited).toBe("SIGTERM");
      await waitFor(() => !isAlive(pid), 1_000);
      // Without the second signal moli would get 5 s to stop.
      expect(Date.now() - second).toBeLessThan(2_000);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }, 60_000);
});
