import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { Agent, get as httpGet } from "node:http";
import process from "node:process";
import { text } from "node:stream/consumers";
import { chromium } from "playwright-core";
import { EngineError, errorText } from "../errors.js";
import { cleanUpOnInterrupt } from "../interrupt.js";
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

interface MoliProcess {
  listening: Promise<number>;
  exited: Promise<string>;
  spawnFailed: Promise<never>;
  gone: Promise<void>;
  output: () => string;
  stop: () => Promise<void>;
  kill: () => void;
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
    kill: () => {
      child.kill("SIGKILL");
    },
  };
}

// process.exit() would orphan moli. Only Playwright's own browsers are killed by Playwright.
function killOnExit(proc: MoliProcess): void {
  process.on("exit", proc.kill);
  void proc.gone.then(() => process.off("exit", proc.kill));
}

function withOutput(proc: MoliProcess, message: string): EngineError {
  const output = proc.output();
  return new EngineError(output === "" ? message : `${message}\n${output}`);
}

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

function get(url: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    // The global agent would follow a proxy from the environment under NODE_USE_ENV_PROXY.
    const agent = new Agent();
    const request = httpGet(url, { agent, signal }, (response) => {
      text(response).then((body) => {
        if (response.statusCode === 200) resolve(body);
        else reject(new Error(`HTTP ${String(response.statusCode)} received from ${url}`));
      }, reject);
    });
    request.on("error", reject);
  });
}

function debuggerUrl(body: string, port: number): string {
  let answer: unknown;
  try {
    answer = JSON.parse(body);
  } catch (error) {
    throw new Error("the answer to /json/version is not JSON", { cause: error });
  }
  const url = (answer as { webSocketDebuggerUrl?: unknown } | null)?.webSocketDebuggerUrl;
  if (typeof url === "string" && URL.canParse(url)) {
    const { protocol, hostname, port: ownPort } = new URL(url);
    if (protocol === "ws:" && hostname === "127.0.0.1" && ownPort === String(port)) return url;
  }
  throw new Error(`moli on port ${String(port)} named an unexpected address: ${String(url)}`);
}

// The address is not left to connectOverCDP: it would ask through the proxy that
// HTTP_PROXY or ALL_PROXY names, which cannot reach this machine's loopback.
async function connect(proc: MoliProcess, port: number, deadline: number): Promise<LaunchedBrowser["browser"]> {
  const giveUp = new AbortController();
  const connecting = get(`http://127.0.0.1:${String(port)}/json/version`, giveUp.signal)
    .then((body) =>
      chromium.connectOverCDP(debuggerUrl(body, port), { timeout: Math.max(1, deadline - Date.now()) }),
    )
    .catch((error: unknown) => {
      throw withOutput(proc, `Could not connect to moli over CDP: ${errorText(error)}`);
    });
  try {
    return await duringStartup(proc, connecting, deadline, "did not accept a CDP connection");
  } finally {
    giveUp.abort();
  }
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
  killOnExit(proc);
  const forget = cleanUpOnInterrupt(proc.stop);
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
  } finally {
    // From here on the caller closes the browser, which stops moli too.
    forget();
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
