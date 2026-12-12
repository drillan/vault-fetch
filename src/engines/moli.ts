import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import process from "node:process";
import { chromium } from "playwright-core";
import { EngineError } from "../errors.js";
import type { BrowserEngine, LaunchOptions, LaunchedBrowser } from "./types.js";

const STARTUP_TIMEOUT_MS = 10_000;
const PROBE_INTERVAL_MS = 50;
const STOP_GRACE_MS = 5_000;
const OUTPUT_TAIL_BYTES = 4_096;
const PROJECT_URL = "https://github.com/lexmount/moli";

export function moliArgs(port: number, loadResources: boolean): string[] {
  const args = ["serve", "--host", "127.0.0.1", "--port", String(port), "--lazy"];
  if (loadResources) args.push("--resource");
  return args;
}

// A fixed port such as moli's default 9222 could belong to a moli that someone
// else started, and connecting to it would drive their browser.
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("Could not read the port assigned by the OS"));
        return;
      }
      server.close((closeError) => {
        if (closeError) reject(closeError);
        else resolve(address.port);
      });
    });
  });
}

interface MoliProcess {
  child: ChildProcess;
  exited: Promise<string>;
  output(): string;
  /** Rejects if moli cannot be spawned (for example, it is not installed). */
  spawnFailed: Promise<never>;
  stop(): Promise<void>;
}

function describeExit(code: number | null, signal: NodeJS.Signals | null): string {
  return signal !== null ? `signal ${signal}` : `exit code ${String(code)}`;
}

function spawnMoli(args: string[]): MoliProcess {
  const child = spawn("moli", args, { stdio: ["ignore", "pipe", "pipe"] });
  let tail = "";
  const collect = (chunk: Buffer): void => {
    tail = (tail + chunk.toString()).slice(-OUTPUT_TAIL_BYTES);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);

  const exited = new Promise<string>((resolve) => {
    child.once("exit", (code, signal) => {
      resolve(describeExit(code, signal));
    });
  });
  const spawnFailed = new Promise<never>((_resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        reject(
          new EngineError(
            `The moli command was not found on PATH. Install it from ${PROJECT_URL}`,
            { cause: error },
          ),
        );
      } else {
        reject(new EngineError(`Failed to start moli: ${error.message}`, { cause: error }));
      }
    });
  });
  // Without a handler, a spawn failure after startup finished would crash the process.
  spawnFailed.catch(() => undefined);

  const hasExited = (): boolean => child.exitCode !== null || child.signalCode !== null;

  // SIGTERM first so moli can clean up; SIGKILL only after a grace period.
  async function stop(): Promise<void> {
    if (hasExited() || child.pid === undefined) return;
    child.kill("SIGTERM");
    let timer: NodeJS.Timeout | undefined;
    const graceful = await Promise.race([
      exited.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => { resolve(false); }, STOP_GRACE_MS);
      }),
    ]);
    clearTimeout(timer);
    if (graceful) return;
    child.kill("SIGKILL");
    await exited;
  }

  return { child, exited, output: () => tail, spawnFailed, stop };
}

/**
 * Terminating signals reach vault-fetch while moli is alive. Node's default
 * action would end vault-fetch and orphan moli, so moli is stopped first and
 * the same signal is then re-raised for the default action.
 */
function guardSignals(proc: MoliProcess): void {
  const handlers = new Map<NodeJS.Signals, () => void>();
  const remove = (): void => {
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
    handlers.clear();
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const handler = (): void => {
      remove();
      proc.stop().then(
        () => process.kill(process.pid, signal),
        (error: unknown) => {
          console.error(`Error: failed to stop moli: ${error instanceof Error ? error.message : String(error)}`);
          process.kill(process.pid, signal);
        },
      );
    };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  void proc.exited.then(remove);
}

async function probeVersion(port: number, deadline: number): Promise<boolean> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/json/version`, {
      signal: AbortSignal.timeout(remaining),
    });
    return response.ok;
  } catch {
    // Connection refused is the expected answer until moli is listening.
    return false;
  }
}

async function waitUntilReady(proc: MoliProcess, port: number, deadline: number): Promise<void> {
  const cancel = new AbortController();
  const poll = (async (): Promise<boolean> => {
    while (!cancel.signal.aborted && Date.now() < deadline) {
      if (await probeVersion(port, deadline)) return true;
      await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));
    }
    return false;
  })();
  let outcome: string;
  try {
    outcome = await Promise.race([
      poll.then((ok) => (ok ? "ready" : "timeout")),
      proc.exited,
      proc.spawnFailed,
    ]);
  } finally {
    cancel.abort();
  }
  if (outcome === "ready") return;
  const output = proc.output().trim();
  const detail = output === "" ? "" : `\n${output}`;
  if (outcome === "timeout") {
    throw new EngineError(`moli did not become ready within the startup limit${detail}`);
  }
  throw new EngineError(`moli exited before it was ready (${outcome})${detail}`);
}

async function connect(port: number, deadline: number): Promise<LaunchedBrowser["browser"]> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new EngineError("moli startup limit reached before connecting");
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new EngineError("moli did not accept a CDP connection within the startup limit"));
    }, remaining);
  });
  const connecting = chromium.connectOverCDP(`http://127.0.0.1:${String(port)}`, {
    timeout: remaining,
  });
  // The limit may win the race; the abandoned attempt must not become an unhandled rejection.
  connecting.catch(() => undefined);
  try {
    return await Promise.race([connecting, limit]);
  } catch (error) {
    if (error instanceof EngineError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new EngineError(`Could not connect to moli over CDP: ${message}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

export async function launchMoli(
  options: LaunchOptions,
  startupTimeoutMs: number = STARTUP_TIMEOUT_MS,
): Promise<LaunchedBrowser> {
  const deadline = Date.now() + startupTimeoutMs;
  const port = await freePort();
  const proc = spawnMoli(moliArgs(port, options.loadResources));
  guardSignals(proc);
  // A child that exits while connecting rejects pending Playwright calls at once.
  let browser: LaunchedBrowser["browser"];
  try {
    await waitUntilReady(proc, port, deadline);
    browser = await connect(port, deadline);
  } catch (startupError) {
    try {
      await proc.stop();
    } catch (stopError) {
      throw new AggregateError(
        [startupError, stopError],
        `${startupError instanceof Error ? startupError.message : String(startupError)}\n` +
          `Also failed to stop moli: ${stopError instanceof Error ? stopError.message : String(stopError)}`,
        { cause: stopError },
      );
    }
    throw startupError;
  }
  return {
    browser,
    async close(): Promise<void> {
      const failures: unknown[] = [];
      try {
        await browser.close();
      } catch (error) {
        failures.push(error);
      }
      try {
        await proc.stop();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) {
        throw new AggregateError(
          failures,
          failures.map((e) => (e instanceof Error ? e.message : String(e))).join("\n"),
        );
      }
    },
  };
}

export const moli: BrowserEngine = {
  name: "moli",
  supportsHeaded: false,
  canReadPdfBody: false,
  launch: (options: LaunchOptions) => launchMoli(options),
};
