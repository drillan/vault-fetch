import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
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
    expect(Camoufox.mock.calls).toEqual([[{ headless: true, os, exclude_addons: ["UBO"] }]]);
  });

  it("shows a window when asked to", async () => {
    const { Camoufox, load } = fakePackage();
    await createCamoufox(load, LINUX).launch({ headless: false, loadResources: true });
    expect(Camoufox).toHaveBeenCalledWith({ headless: false, os: "linux", exclude_addons: ["UBO"] });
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

  it("closes the browser on close() and propagates a failure to do so", async () => {
    const { browser, load } = fakePackage();
    const launched = await createCamoufox(load, LINUX).launch(HEADLESS);
    await launched.close();
    expect(browser.close).toHaveBeenCalledOnce();
    browser.close.mockRejectedValue(new Error("close failed"));
    await expect(launched.close()).rejects.toThrow("close failed");
  });
});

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

  function run(engine: string[]) {
    return spawnSync("node", [join(dir, "dist", "cli.js"), "fetch", "http://127.0.0.1:1/", "--dry-run", "--dest", dir, ...engine], {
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
    expect(result.stderr).toContain("npm install -g camoufox@0.5.9");
    expect(result.stdout).toBe("");
  }, 60_000);

  it("names a missing dependency of the package instead of suggesting to install the package", () => {
    installPackage('import "camoufox-dependency";');
    const result = run(["--engine", "camoufox"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("camoufox-dependency");
    expect(result.stderr).not.toContain("npm install");
  }, 60_000);

  it("loads the package only when the engine is camoufox", () => {
    const marker = join(dir, "loaded");
    installPackage(
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "");` +
        'export function installedVerStr() { throw new Error("no browser"); }',
    );
    // Port 1 refuses the connection, so the default engine got as far as opening the page.
    const byDefault = run([]);
    expect(byDefault.stderr).toContain("ERR_");
    expect(existsSync(marker)).toBe(false);

    expect(run(["--engine", "camoufox"]).stderr).toContain("camoufox fetch");
    expect(existsSync(marker)).toBe(true);
  }, 60_000);
});
