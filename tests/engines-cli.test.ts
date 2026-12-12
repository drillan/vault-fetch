import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");

describe("--engine validation in the built CLI", () => {
  let home: string;

  beforeAll(() => {
    execFileSync("npm", ["run", "build"], { cwd: join(import.meta.dirname, ".."), stdio: "ignore" });
  }, 60_000);

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "vault-fetch-cli-"));
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  function run(args: string[], env: Record<string, string>) {
    return spawnSync("node", [CLI, ...args], {
      encoding: "utf-8",
      timeout: 60_000,
      input: "",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        CLOAKBROWSER_CACHE_DIR: join(homedir(), ".cloakbrowser"),
        ...env,
      },
    });
  }

  it.each([
    ["fetch", ["fetch", "http://127.0.0.1:1/", "--dest", tmpdir(), "--engine", "firefox"], {}],
    ["login", ["login", "http://127.0.0.1:1/", "--engine", "firefox"], {}],
    ["fetch (env)", ["fetch", "http://127.0.0.1:1/", "--dest", tmpdir()], { VAULT_FETCH_ENGINE: "firefox" }],
    ["login (env)", ["login", "http://127.0.0.1:1/"], { VAULT_FETCH_ENGINE: "firefox" }],
  ] as const)("%s exits 1 on an invalid engine", (_label, args, env) => {
    const result = run([...args], { ...env });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid engine: "firefox"');
  }, 60_000);

  it("login reports a missing browser binary as an error", () => {
    const result = run(["login", "http://127.0.0.1:1/"], {
      CLOAKBROWSER_BINARY_PATH: join(home, "does-not-exist"),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Error:");
  }, 60_000);
});
