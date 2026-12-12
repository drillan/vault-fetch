import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { SessionError, errorText } from "./errors.js";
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

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Returns null when no session was saved for the site. */
export function readSession(url: string, sessionsDir: string): SessionState | null {
  const sessionPath = getSessionPath(url, sessionsDir);
  try {
    return JSON.parse(readFileSync(sessionPath, "utf-8")) as SessionState;
  } catch (error) {
    if (isMissing(error)) return null;
    // Not treated as "no session": the page would be saved as a visitor sees it.
    throw new SessionError(`Cannot read the saved session ${sessionPath}: ${errorText(error)}`, {
      cause: error,
    });
  }
}

function isOpenToOthers(path: string): boolean {
  return (statSync(path).mode & GROUP_AND_OTHERS) !== 0;
}

export function ensureSessionDir(sessionsDir: string): void {
  mkdirSync(sessionsDir, { recursive: true, mode: OWNER_ONLY_DIR });
  // Windows has no such permissions and always reports the directory as open.
  if (process.platform === "win32" || !isOpenToOthers(sessionsDir)) return;
  // The mode above is ignored for a directory that already exists. Sessions of
  // other sites are not changed one by one: the closed directory already protects
  // them, and one that cannot be changed would stop an unrelated login.
  const problem = `Cannot restrict ${sessionsDir} to its owner, so login cookies saved there could be read by others`;
  try {
    chmodSync(sessionsDir, OWNER_ONLY_DIR);
  } catch (error) {
    throw new Error(`${problem}: ${errorText(error)}`, { cause: error });
  }
  // Some file systems accept the change and ignore it.
  if (isOpenToOthers(sessionsDir)) {
    throw new Error(`${problem}: the file system ignored the change`);
  }
}

/** Returns the file to write, which is the target if the session is a symbolic link. */
export function prepareSessionTarget(url: string, sessionsDir: string): string {
  ensureSessionDir(sessionsDir);
  const sessionPath = getSessionPath(url, sessionsDir);
  if (lstatSync(sessionPath, { throwIfNoEntry: false }) === undefined) return sessionPath;
  return realpathSync(sessionPath);
}

/** Returns the path of the saved session. */
export function saveSession(url: string, sessionsDir: string, state: SessionState): string {
  // Again, because the directory may have been deleted during the manual login.
  const target = prepareSessionTarget(url, sessionsDir);
  const content = JSON.stringify(state, undefined, 2);
  const temporaryPath = `${target}.${randomUUID()}.tmp`;
  // Not storageState({ path }): it creates the file readable by other users. Not
  // written in place: a failure would destroy the login saved before.
  const fd = openSync(temporaryPath, "wx", OWNER_ONLY_FILE);
  try {
    try {
      writeFileSync(fd, content);
    } finally {
      closeSync(fd);
    }
    renameSync(temporaryPath, target);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
  return getSessionPath(url, sessionsDir);
}
