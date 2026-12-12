import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  getSessionPath,
  sessionExists,
  getSessionDir,
  ensureSessionDir,
  saveSession,
} from "../src/session.js";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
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

describe("sessionExists", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `vault-fetch-session-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns false when no session file exists", () => {
    expect(sessionExists("https://example.com", tmpDir)).toBe(false);
  });

  it("returns true when session file exists", () => {
    writeFileSync(join(tmpDir, "example.com.json"), "{}");
    expect(sessionExists("https://example.com", tmpDir)).toBe(true);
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
