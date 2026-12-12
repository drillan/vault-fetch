import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { chmod, created } = vi.hoisted(() => ({
  chmod: { ignored: false },
  created: { openToOthers: false },
}));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    chmodSync: (...args: Parameters<typeof fs.chmodSync>) => {
      if (!chmod.ignored) fs.chmodSync(...args);
    },
    openSync: (path: string, flags: string, mode: number) => {
      const fd = fs.openSync(path, flags, mode);
      if (created.openToOthers) fs.fchmodSync(fd, 0o755);
      return fd;
    },
  };
});

import { SessionError } from "../src/errors.js";
import {
  getSessionPath,
  getSessionDir,
  ensureSessionDir,
  prepareSessionTarget,
  readSession,
  saveSession,
} from "../src/session.js";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  lstatSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import { tmpdir } from "node:os";

describe("getSessionPath", () => {
  it("extracts domain from URL for session path", () => {
    const path = getSessionPath("https://note.com/article/123", "/sessions");
    expect(path).toBe("/sessions/note.com.json");
  });

  it("handles subdomain URLs", () => {
    const path = getSessionPath("https://sub.example.com/page", "/sessions");
    expect(path).toBe("/sessions/sub.example.com.json");
  });
});

describe("readSession", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "vault-fetch-session-read-"));
  });

  afterEach(() => {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns null when nothing was saved", () => {
    expect(readSession("https://example.com", dir)).toBeNull();
    expect(readSession("https://example.com", join(dir, "missing"))).toBeNull();
  });

  it("returns the saved state", () => {
    const state = { cookies: [], origins: [] };
    saveSession("https://example.com", dir, state);
    expect(readSession("https://example.com/page", dir)).toEqual(state);
  });

  it.runIf(process.getuid?.() !== 0)("fails when the directory cannot be entered", () => {
    saveSession("https://example.com", dir, { cookies: [], origins: [] });
    chmodSync(dir, 0o000);
    expect(() => readSession("https://example.com", dir)).toThrow(SessionError);
    expect(() => readSession("https://example.com", dir)).toThrow(/example\.com\.json.*EACCES/);
  });

  it("fails when the session is a link without a target", () => {
    symlinkSync(join(dir, "unmounted", "example.json"), join(dir, "example.com.json"));
    expect(() => readSession("https://example.com", dir)).toThrow(/Cannot read the saved session.*ENOENT/);
  });

  it("returns null for a host name too long to have a session file", () => {
    const host = `${"a.".repeat(125)}ab`;
    expect(readSession(`https://${host}/`, dir)).toBeNull();
  });

  it.each([
    ["empty", ""],
    ["missing a quote before a cookie value", '{"cookies":[{"name":"sid","value":SECRETTOKEN"}]}'],
  ])("fails without showing the content when the file is %s", (_label, content) => {
    writeFileSync(join(dir, "example.com.json"), content);
    let thrown: unknown;
    try {
      readSession("https://example.com", dir);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SessionError);
    expect((thrown as Error).message).toMatch(/example\.com\.json: not valid JSON/);
    expect(inspect(thrown)).not.toContain("SECRET");
  });
});

describe("getSessionDir", () => {
  it("returns path under ~/.config/vault-fetch/sessions", () => {
    const dir = getSessionDir();
    expect(dir).toContain("vault-fetch");
    expect(dir).toContain("sessions");
  });
});

describe("session permissions", () => {
  const STATE = { cookies: [], origins: [{ origin: "https://example.com", localStorage: [] }] };
  let root: string;
  let dir: string;

  const mode = (path: string): number => statSync(path).mode & 0o777;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "vault-fetch-session-mode-"));
    dir = join(root, "vault-fetch", "sessions");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("creates the directory for the owner only", () => {
    ensureSessionDir(dir);
    expect(mode(dir)).toBe(0o700);
  });

  it("saves the state in a file only the owner can read", () => {
    ensureSessionDir(dir);
    const path = saveSession("https://example.com/login", dir, STATE);
    expect(path).toBe(join(dir, "example.com.json"));
    expect(mode(path)).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual(STATE);
  });

  it("restricts a directory created by earlier versions", () => {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);

    ensureSessionDir(dir);

    expect(mode(dir)).toBe(0o700);
  });

  it("is not stopped by another site's session that cannot be changed", () => {
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(root, "missing"), join(dir, "note.com.json"));

    const path = saveSession("https://example.com", dir, STATE);

    expect(mode(path)).toBe(0o600);
  });

  it("keeps the saved session and leaves no other file when saving fails", () => {
    ensureSessionDir(dir);
    const path = saveSession("https://example.com", dir, STATE);
    const before = readFileSync(path, "utf-8");
    const unwritable = { cookies: [], origins: [], toJSON: () => { throw new Error("disk full"); } };

    expect(() => saveSession("https://example.com", dir, unwritable)).toThrow("disk full");

    expect(readFileSync(path, "utf-8")).toBe(before);
    expect(readdirSync(dir)).toEqual(["example.com.json"]);
  });

  it("leaves no temporary file when the session cannot be replaced", () => {
    mkdirSync(join(dir, "example.com.json"), { recursive: true });

    expect(() => saveSession("https://example.com", dir, STATE)).toThrow();

    expect(readdirSync(dir)).toEqual(["example.com.json"]);
  });

  it("does not touch a directory that is already closed to others", () => {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o500);

    ensureSessionDir(dir);

    expect(mode(dir)).toBe(0o500);
    chmodSync(dir, 0o700);
  });

  it.runIf(process.getuid?.() !== 0)("names a directory whose permissions cannot be changed", () => {
    // Owned by root on every Linux and macOS system.
    expect(() => { ensureSessionDir("/usr"); }).toThrow(
      /Cannot restrict \/usr to its owner.*login cookies.*EPERM/,
    );
  });

  it("fails when the file system ignores the permission change", () => {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);
    chmod.ignored = true;
    try {
      expect(() => { ensureSessionDir(dir); }).toThrow(/Cannot restrict .*login cookies/);
    } finally {
      chmod.ignored = false;
    }
  });

  it("writes through a symbolic link", () => {
    ensureSessionDir(dir);
    const target = join(root, "elsewhere.json");
    writeFileSync(target, "{}");
    const link = join(dir, "example.com.json");
    symlinkSync(target, link);

    saveSession("https://example.com", dir, STATE);

    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, "utf-8"))).toEqual(STATE);
    expect(mode(target)).toBe(0o600);
  });

  it("does not write cookies where the file cannot be restricted", () => {
    ensureSessionDir(dir);
    created.openToOthers = true;
    try {
      expect(() => saveSession("https://example.com", dir, STATE)).toThrow(/Cannot restrict .*login cookies/);
    } finally {
      created.openToOthers = false;
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  it("saves a session for a long host name", () => {
    const host = `${"a.".repeat(107)}a`;
    const path = saveSession(`https://${host}/`, dir, STATE);
    expect(path).toBe(join(dir, `${host}.json`));
    expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual(STATE);
  });

  it("refuses a link without a target before the login starts", () => {
    ensureSessionDir(dir);
    symlinkSync(join(root, "unmounted", "example.json"), join(dir, "example.com.json"));
    expect(() => prepareSessionTarget("https://example.com", dir)).toThrow(/ENOENT/);
  });

  it("is not stopped by a temporary file left by a killed login", () => {
    ensureSessionDir(dir);
    const left = join(dir, `example.com.json.${String(process.pid)}.tmp`);
    writeFileSync(left, "left");

    saveSession("https://example.com", dir, STATE);

    expect(readFileSync(left, "utf-8")).toBe("left");
  });

  it("saves even if the directory was deleted during the login", () => {
    ensureSessionDir(dir);
    rmSync(dir, { recursive: true });

    const path = saveSession("https://example.com", dir, STATE);

    expect(mode(dir)).toBe(0o700);
    expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual(STATE);
  });

  it("replaces an older, longer session completely", () => {
    ensureSessionDir(dir);
    const path = join(dir, "example.com.json");
    writeFileSync(path, "x".repeat(5000));
    chmodSync(path, 0o644);

    saveSession("https://example.com", dir, STATE);

    expect(mode(path)).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual(STATE);
  });
});
