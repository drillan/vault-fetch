import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import process from "node:process";
import { chromium } from "playwright-core";
import { EngineError } from "../errors.js";
import type { BrowserEngine, LaunchOptions, LaunchedBrowser } from "./types.js";

const STARTUP_TIMEOUT_MS = 10_000;
const CLOSE_TIMEOUT_MS = 5_000;
const STOP_GRACE_MS = 5_000;
const OUTPUT_TAIL_BYTES = 4_096;
const PROJECT_URL = "https://github.com/lexmount/moli";
const ANSI_CODES = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const LISTENING_LINE = /protocol server listening addr=127\.0\.0\.1:(\d+)\s*$/;

// Port 0 plus the address moli prints, never a port picked beforehand: a port
// released before moli binds it could be taken by another process, and we
// would then drive that process's browser.
export function moliArgs(loadResources: boolean): string[] {
  const args = ["serve", "--host", "127.0.0.1", "--port", "0", "--log-level", "info", "--lazy"];
  if (loadResources) args.push("--resource");
  return args;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface MoliProcess {
  /** Resolves with the port moli reports; never settles if moli never reports one. */
  listening: Promise<number>;
  /** Resolves with a description of the exit. */
  exited: Promise<string>;
  /** Rejects when moli cannot be spawned. */
  spawnFailed: Promise<never>;
  /** Settles once no child is alive any more, whether it exited or never started. */
  gone: Promise<void>;
  output(): string;
  stop(): Promise<void>;
  kill(): void;
}

function spawnMoli(args: string[]): MoliProcess {
  const child: ChildProcess = spawn("moli", args, { stdio: ["ignore", "pipe", "pipe"] });
  let tail = "";
  let resolveListening: (port: number) => void = () => undefined;
  const listening = new Promise<number>((resolve) => {
    resolveListening = resolve;
  });

  // Partial lines are buffered per stream because a chunk can end mid-line.
  const watch = (stream: NodeJS.ReadableStream | null): void => {
    let pending = "";
    stream?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      tail = (tail + text).slice(-OUTPUT_TAIL_BYTES);
      pending += text;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const match = LISTENING_LINE.exec(line.replace(ANSI_CODES, ""));
        if (match?.[1] !== undefined) resolveListening(Number(match[1]));
      }
    });
  };
  watch(child.stdout);
  watch(child.stderr);

  const exited = new Promise<string>((resolve) => {
    child.once("exit", (code, signal) => {
      resolve(signal !== null ? `signal ${signal}` : `exit code ${String(code)}`);
    });
  });
  const spawnFailed = new Promise<never>((_resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "ENOENT"
          ? new EngineError(`The moli command was not found on PATH. Install it from ${PROJECT_URL}`, {
              cause: error,
            })
          : new EngineError(`Failed to start moli: ${error.message}`, { cause: error }),
      );
    });
  });
  // Node emits `error` but no `exit` when spawning fails.
  const gone = Promise.race([exited.then(() => undefined), spawnFailed.catch(() => undefined)]);

  const hasExited = (): boolean => child.exitCode !== null || child.signalCode !== null;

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

  return {
    listening,
    exited,
    spawnFailed,
    gone,
    output: () => tail.replace(ANSI_CODES, "").trim(),
    stop,
    kill: () => child.kill("SIGKILL"),
  };
}

// Node's default action for SIGINT/SIGTERM would end vault-fetch and orphan
// moli, so the handlers stay until the child is gone and the first signal is
// re-raised only then. A second signal means the user is impatient: SIGKILL.
function guardSignals(proc: MoliProcess): void {
  let first: NodeJS.Signals | undefined;
  const handlers = new Map<NodeJS.Signals, () => void>();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const handler = (): void => {
      if (first !== undefined) {
        proc.kill();
        return;
      }
      first = signal;
      proc.stop().catch((error: unknown) => {
        console.error(`Error: failed to stop moli: ${errorText(error)}`);
      });
    };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  void proc.gone.then(() => {
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
    if (first !== undefined) process.kill(process.pid, first);
  });
}

function withOutput(proc: MoliProcess, message: string): EngineError {
  const output = proc.output();
  return new EngineError(output === "" ? message : `${message}\n${output}`);
}

/** Waits for `step`, failing if moli exits, cannot be spawned or the deadline passes. */
async function duringStartup<T>(
  proc: MoliProcess,
  step: Promise<T>,
  deadline: number,
  what: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(withOutput(proc, `moli ${what} within the startup limit`));
    }, Math.max(0, deadline - Date.now()));
  });
  const exit = proc.exited.then((how): never => {
    throw withOutput(proc, `moli exited during startup (${how})`);
  });
  // The race may be lost by `step`; its late rejection must not go unhandled.
  step.catch(() => undefined);
  exit.catch(() => undefined);
  try {
    return await Promise.race([step, exit, proc.spawnFailed, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function connect(proc: MoliProcess, port: number, deadline: number): Promise<LaunchedBrowser["browser"]> {
  const connecting = chromium
    .connectOverCDP(`http://127.0.0.1:${String(port)}`, { timeout: Math.max(1, deadline - Date.now()) })
    .catch((error: unknown) => {
      throw withOutput(proc, `Could not connect to moli over CDP: ${errorText(error)}`);
    });
  return duringStartup(proc, connecting, deadline, "did not accept a CDP connection");
}

async function withLimit<T>(work: Promise<T>, limitMs: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${what} did not finish within ${String(limitMs)} ms`));
    }, limitMs);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

export async function launchMoli(
  options: LaunchOptions,
  startupTimeoutMs: number = STARTUP_TIMEOUT_MS,
  closeTimeoutMs: number = CLOSE_TIMEOUT_MS,
): Promise<LaunchedBrowser> {
  const deadline = Date.now() + startupTimeoutMs;
  const proc = spawnMoli(moliArgs(options.loadResources));
  guardSignals(proc);
  let browser: LaunchedBrowser["browser"];
  try {
    const port = await duringStartup(proc, proc.listening, deadline, "did not report its port");
    browser = await connect(proc, port, deadline);
  } catch (startupError) {
    try {
      await proc.stop();
    } catch (stopError) {
      throw new AggregateError(
        [startupError, stopError],
        `${errorText(startupError)}\nAlso failed to stop moli: ${errorText(stopError)}`,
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
        await withLimit(browser.close(), closeTimeoutMs, "browser.close()");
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
        throw new AggregateError(failures, failures.map(errorText).join("\n"));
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
