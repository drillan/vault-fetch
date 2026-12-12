import { spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCamoufox } from "../../src/engines/camoufox.js";
import { getEngine } from "../../src/engines/index.js";
import { EngineError } from "../../src/errors.js";

type Load = Parameters<typeof createCamoufox>[0];

const REPO = join(import.meta.dirname, "..", "..");
const HEADLESS = { headless: true, loadResources: false };
const LINUX = { platform: "linux", versions: { node: "22.15.0" } };

function fakePackage() {
  const browser = { close: vi.fn().mockResolvedValue(undefined) };
  const Camoufox = vi.fn().mockResolvedValue(browser);
  const installedVerStr = vi.fn().mockReturnValue("158.0.1-beta.41");
  const load = vi.fn().mockResolvedValue({ Camoufox, installedVerStr });
  return { browser, Camoufox, installedVerStr, load: load as unknown as Load & typeof load };
}

async function launchError(load: Load, host = LINUX): Promise<Error> {
  const error = await createCamoufox(load, host).launch(HEADLESS).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(EngineError);
  return error as Error;
}

describe("camoufox engine", () => {
  it("is selectable, can show a window and can read a PDF body", () => {
    const engine = getEngine("camoufox");
    expect(engine.name).toBe("camoufox");
    expect(engine.supportsHeaded).toBe(true);
    expect(engine.canReadPdfBody).toBe(true);
  });

  it.each([
    ["linux", "linux"],
    ["darwin", "macos"],
    ["win32", "windows"],
  ])("on %s launches as %s without the bundled ad blocker", async (platform, os) => {
    const { Camoufox, load } = fakePackage();
    await createCamoufox(load, { ...LINUX, platform }).launch(HEADLESS);
    expect(Camoufox.mock.calls).toEqual([
      [{ headless: true, os, exclude_addons: ["UBO"], browser: "158.0.1-beta.41" }],
    ]);
  });

  it("shows a window when asked to", async () => {
    const { Camoufox, load } = fakePackage();
    await createCamoufox(load, LINUX).launch({ headless: false, loadResources: true });
    expect(Camoufox).toHaveBeenCalledWith(expect.objectContaining({ headless: false }));
  });

  it("refuses an OS Camoufox has no browser for, without loading the package", async () => {
    const { load } = fakePackage();
    const error = await launchError(load, { ...LINUX, platform: "freebsd" });
    expect(error.message).toContain("freebsd");
    expect(load).not.toHaveBeenCalled();
  });

  it.each(["20.19.0", "22.14.0"])("refuses Node.js %s, without loading the package", async (node) => {
    const { load } = fakePackage();
    const error = await launchError(load, { ...LINUX, versions: { node } });
    expect(error.message).toContain("22.15");
    expect(error.message).toContain(node);
    expect(load).not.toHaveBeenCalled();
  });

  it.each(["22.15.0", "24.0.0"])("accepts Node.js %s", async (node) => {
    const { browser, load } = fakePackage();
    const launched = await createCamoufox(load, { ...LINUX, versions: { node } }).launch(HEADLESS);
    expect(launched.browser).toBe(browser);
  });

  it("suggests to install the version that package.json declares", async () => {
    const { peerDependencies, devDependencies } = JSON.parse(
      readFileSync(join(REPO, "package.json"), "utf-8"),
    ) as Record<"peerDependencies" | "devDependencies", { camoufox: string }>;
    const missing = Object.assign(new Error("Cannot find package 'camoufox' imported from /dist/cli.js"), {
      code: "ERR_MODULE_NOT_FOUND",
    });
    const error = await launchError(() => Promise.reject(missing));
    const hinted = /npm install -g camoufox@([\w.-]+)/.exec(error.message)?.[1];
    expect(hinted).toBe(peerDependencies.camoufox);
    expect(hinted).toBe(devDependencies.camoufox);
  });

  it("keeps the cause of any other failure to load the package", async () => {
    const original = new Error("broken binding");
    const error = await launchError(() => Promise.reject(original));
    expect(error.message).toContain("broken binding");
    expect(error.message).not.toContain("npm install");
    expect(error.cause).toBe(original);
  });

  it("never starts Camoufox when its browser is missing, as that would download it", async () => {
    const { Camoufox, installedVerStr, load } = fakePackage();
    const original = new Error("official/stable is not installed.");
    installedVerStr.mockImplementation(() => { throw original; });
    const error = await launchError(load);
    expect(error.message).toContain("camoufox fetch");
    expect(error.message).toContain(original.message);
    expect(error.cause).toBe(original);
    expect(Camoufox).not.toHaveBeenCalled();
  });

  it("suggests to install the browser when the installed one does not start", async () => {
    const { Camoufox, load } = fakePackage();
    const original = new Error("executable is gone");
    Camoufox.mockRejectedValue(original);
    const error = await launchError(load);
    expect(error.message).toContain("executable is gone");
    expect(error.message).toContain("camoufox fetch");
    expect(error.cause).toBe(original);
  });

  it("closes the browser on close() and propagates a failure to do so", async () => {
    const { browser, load } = fakePackage();
    const launched = await createCamoufox(load, LINUX).launch(HEADLESS);
    await launched.close();
    expect(browser.close).toHaveBeenCalledOnce();
    browser.close.mockRejectedValue(new Error("close failed"));
    await expect(launched.close()).rejects.toThrow("close failed");
  });
});

function nodeIsTooOld(): boolean {
  const [major, minor] = process.versions.node.split(".").map(Number);
  return major < 22 || (major === 22 && minor < 15);
}

/** vault-fetch runs on older Node.js than Camoufox does, and there the version check comes first. */
function expectCamoufoxError(stderr: string, expected: string): void {
  expect(stderr).toContain(nodeIsTooOld() ? "needs Node.js 22.15" : expected);
}

// Node's own resolution errors matter here, so the built CLI runs from a copy
// whose node_modules the test controls.
describe("the built CLI with and without the camoufox package", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "vault-fetch-camoufox-"));
    cpSync(join(REPO, "dist"), join(dir, "dist"), { recursive: true });
    cpSync(join(REPO, "package.json"), join(dir, "package.json"));
    mkdirSync(join(dir, "node_modules"));
    for (const name of readdirSync(join(REPO, "node_modules"))) {
      if (name === "camoufox" || name.startsWith(".")) continue;
      symlinkSync(join(REPO, "node_modules", name), join(dir, "node_modules", name));
    }
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function installPackage(source: string): void {
    const target = join(dir, "node_modules", "camoufox");
    mkdirSync(target);
    writeFileSync(join(target, "package.json"), '{"name":"camoufox","type":"module","main":"index.js"}');
    writeFileSync(join(target, "index.js"), source);
  }

  function run(engine: string[], cli = join(dir, "dist", "cli.js"), nodeArgs: string[] = []) {
    return spawnSync(process.execPath, [...nodeArgs, cli, "fetch", "http://127.0.0.1:1/", "--dry-run", "--dest", dir, ...engine], {
      encoding: "utf-8",
      timeout: 60_000,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        XDG_CACHE_HOME: join(dir, "cache"),
        CLOAKBROWSER_CACHE_DIR: join(homedir(), ".cloakbrowser"),
      },
    });
  }

  it("explains how to install the missing package", () => {
    const result = run(["--engine", "camoufox"]);
    expect(result.status).toBe(1);
    expectCamoufoxError(result.stderr, "npm install -g camoufox@0.5.9");
    expect(result.stdout).toBe("");
  }, 60_000);

  it("names a missing dependency of the package instead of suggesting to install the package", () => {
    installPackage('import "camoufox-dependency";');
    const result = run(["--engine", "camoufox"]);
    expect(result.status).toBe(1);
    expectCamoufoxError(result.stderr, "camoufox-dependency");
    expect(result.stderr).not.toContain("npm install");
  }, 60_000);

  it("loads the package only when the engine is camoufox", () => {
    const marker = join(dir, "loaded");
    installPackage(
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "");` +
        'export function installedVerStr() { throw new Error("no browser"); }',
    );
    // Chromium itself blocks port 1 (net::ERR_UNSAFE_PORT), so the default engine got as far as opening the page.
    expect(run([]).stderr).toContain("net::ERR_");
    expect(existsSync(marker)).toBe(false);

    expectCamoufoxError(run(["--engine", "camoufox"]).stderr, "camoufox fetch");
    expect(existsSync(marker)).toBe(!nodeIsTooOld());
  }, 60_000);

  // Real package, fake cache: a build the user pinned, which the package counts as
  // installed but too old, made Camoufox() download another one.
  it("downloads nothing when the pinned browser is unsupported", () => {
    const cache = join(dir, "cache", "camoufox");
    const build = join("browsers", "official", "134.0.2-alpha.0");
    mkdirSync(join(cache, build), { recursive: true });
    // Without this file the package deletes the cache as data of an old release.
    writeFileSync(join(cache, ".0.5_FLAG"), "");
    writeFileSync(join(cache, "config.json"), JSON.stringify({ pinned: "134.0.2-alpha.0", active_version: build }));
    writeFileSync(join(cache, build, "version.json"), '{"version":"134.0.2","build":"alpha.0","interface":1}');

    const attempts = join(dir, "attempts");
    const blocker = join(dir, "block-network.mjs");
    writeFileSync(
      blocker,
      `import { appendFileSync } from "node:fs";
      globalThis.fetch = async (url) => {
        appendFileSync(${JSON.stringify(attempts)}, String(url) + "\\n");
        throw new Error("network blocked");
      };`,
    );
    const result = run(["--engine", "camoufox"], join(REPO, "dist", "cli.js"), ["--import", pathToFileURL(blocker).href]);
    expect(existsSync(attempts) ? readFileSync(attempts, "utf-8") : "").toBe("");
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expectCamoufoxError(result.stderr, "camoufox fetch");
    expectCamoufoxError(result.stderr, "134.0.2-alpha.0");
  }, 60_000);
});
