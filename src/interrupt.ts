import process from "node:process";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { errorText } from "./errors.js";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type Signal = (typeof SIGNALS)[number];
// Moli may need 5 s to close its connection and 5 s more to exit.
const CLEANUP_LIMIT_MS = 11_000;

type Cleanup = () => Promise<void>;
const cleanups = new Set<Cleanup>();

/** Registers what an interrupt has to clean up. Returns the function that takes it back. */
export function cleanUpOnInterrupt(cleanup: Cleanup): () => void {
  cleanups.add(cleanup);
  return () => {
    cleanups.delete(cleanup);
  };
}

async function cleanUp(): Promise<void> {
  const all = [...cleanups].map((cleanup) =>
    cleanup().catch((error: unknown) => {
      console.error(`Error: failed to clean up after the interrupt: ${errorText(error)}`);
    }),
  );
  await Promise.race([Promise.all(all), delay(CLEANUP_LIMIT_MS)]);
}

function listen(handler: (signal: Signal) => void): () => void {
  for (const signal of SIGNALS) process.on(signal, handler);
  return () => {
    for (const signal of SIGNALS) process.off(signal, handler);
  };
}

// Raised on exit, not at once: process.exit() first runs the exit listeners with
// which Playwright and moli.ts kill browsers that are still alive. It also covers
// Playwright's own SIGINT handler, which calls process.exit(130).
function raiseOnExit(signal: Signal): void {
  process.on("exit", () => {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  });
}

// Listeners run when the event loop polls, so a signal that arrived during
// synchronous code is still unseen. One turn may begin after the poll phase.
async function seePendingSignals(): Promise<void> {
  await nextTurn();
  await nextTurn();
}

/**
 * Runs `work`, which starts a browser. After a signal it never settles: the
 * process ends by that signal once the browser is cleaned up. Keep other work
 * out, since a listener replaces the default action, and synchronous code could
 * then no longer be interrupted.
 */
export async function interruptible<T>(work: () => Promise<T>): Promise<T> {
  let first: Signal | undefined;
  const stopListening = listen((signal) => {
    if (first !== undefined) process.exit(1);
    first = signal;
    raiseOnExit(signal);
    // Nothing registered means the browser is still starting. Waiting for even a
    // microtask would let Playwright's signal handler take over: it kills that
    // browser without a chance to delete the profile, which its exit listener does.
    if (cleanups.size === 0) process.exit(1);
    void cleanUp().then(() => process.exit(1));
  });
  try {
    return await work();
  } finally {
    await seePendingSignals();
    if (first !== undefined) await new Promise<never>(() => undefined);
    stopListening();
  }
}

/** Runs `work` to its end even if a signal arrives, and only then lets the signal end the process. */
export async function uninterrupted(work: () => void): Promise<void> {
  let received: Signal | undefined;
  const stopListening = listen((signal) => {
    received ??= signal;
  });
  try {
    work();
  } finally {
    await seePendingSignals();
    stopListening();
    if (received !== undefined) {
      raiseOnExit(received);
      process.exit(1);
    }
  }
}
