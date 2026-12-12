import {
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  mkdirSync,
  openSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { getConfigDir } from "./paths.js";

const SESSIONS_DIR = join(getConfigDir(), "sessions");
const OWNER_ONLY_DIR = 0o700;
const OWNER_ONLY_FILE = 0o600;

type SessionState = Awaited<ReturnType<BrowserContext["storageState"]>>;

export function getSessionDir(): string {
  return SESSIONS_DIR;
}

function extractDomain(url: string): string {
  const parsed = new URL(url);
  return parsed.hostname;
}

export function getSessionPath(url: string, sessionsDir: string): string {
  const domain = extractDomain(url);
  return join(sessionsDir, `${domain}.json`);
}

export function sessionExists(url: string, sessionsDir: string): boolean {
  const sessionPath = getSessionPath(url, sessionsDir);
  return existsSync(sessionPath);
}

export function ensureSessionDir(sessionsDir: string): void {
  mkdirSync(sessionsDir, { recursive: true, mode: OWNER_ONLY_DIR });
  // The mode above is ignored for a directory that already exists, and earlier
  // versions left both it and the sessions in it readable by other users.
  chmodSync(sessionsDir, OWNER_ONLY_DIR);
  for (const name of readdirSync(sessionsDir)) {
    if (name.endsWith(".json")) chmodSync(join(sessionsDir, name), OWNER_ONLY_FILE);
  }
}

/** Returns the path of the saved file. */
export function saveSession(url: string, sessionsDir: string, state: SessionState): string {
  const sessionPath = getSessionPath(url, sessionsDir);
  // Not storageState({ path }): it creates the file readable by other users.
  const fd = openSync(sessionPath, "w", OWNER_ONLY_FILE);
  try {
    fchmodSync(fd, OWNER_ONLY_FILE);
    writeFileSync(fd, JSON.stringify(state, undefined, 2));
  } finally {
    closeSync(fd);
  }
  return sessionPath;
}
