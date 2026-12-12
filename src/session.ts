import {
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { errorText } from "./errors.js";
import { getConfigDir } from "./paths.js";

const SESSIONS_DIR = join(getConfigDir(), "sessions");
const OWNER_ONLY_DIR = 0o700;
const OWNER_ONLY_FILE = 0o600;
const GROUP_AND_OTHERS = 0o077;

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
  // The mode above is ignored for a directory that already exists. Sessions of
  // other sites are not changed one by one: the closed directory already protects
  // them, and one that cannot be changed would stop an unrelated login.
  if ((statSync(sessionsDir).mode & GROUP_AND_OTHERS) === 0) return;
  try {
    chmodSync(sessionsDir, OWNER_ONLY_DIR);
  } catch (error) {
    throw new Error(
      `Cannot restrict ${sessionsDir} to its owner, so login cookies saved there could be read by others: ${errorText(error)}`,
      { cause: error },
    );
  }
}

/** Returns the path of the saved file. */
export function saveSession(url: string, sessionsDir: string, state: SessionState): string {
  // Again, because the directory may have been deleted during the manual login.
  ensureSessionDir(sessionsDir);
  const sessionPath = getSessionPath(url, sessionsDir);
  const temporaryPath = `${sessionPath}.${String(process.pid)}.tmp`;
  // Not storageState({ path }): it creates the file readable by other users. Not
  // written in place: a failure would destroy the login saved before.
  try {
    writeFileSync(temporaryPath, JSON.stringify(state, undefined, 2), {
      mode: OWNER_ONLY_FILE,
      flag: "wx",
    });
    renameSync(temporaryPath, sessionPath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
  return sessionPath;
}
