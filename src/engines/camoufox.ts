import process from "node:process";
import type { Browser } from "playwright-core";
import { EngineError, errorText } from "../errors.js";
import type { BrowserEngine, LaunchOptions, LaunchedBrowser } from "./types.js";

type CamoufoxPackage = typeof import("camoufox");

/** The parts of `process` that decide whether Camoufox can run. */
interface Host {
  platform: string;
  versions: { node: string };
}

const PACKAGE = "camoufox@0.5.9";
const MIN_NODE = { major: 22, minor: 15 };
const OS_NAMES = new Map([
  ["linux", "linux"],
  ["darwin", "macos"],
  ["win32", "windows"],
]);

function osName(platform: string): string {
  const name = OS_NAMES.get(platform);
  if (name === undefined) {
    throw new EngineError(`The camoufox engine does not support this OS: ${platform}`);
  }
  return name;
}

function requireNode(version: string): void {
  const [major, minor] = version.split(".").map(Number);
  if (major > MIN_NODE.major || (major === MIN_NODE.major && minor >= MIN_NODE.minor)) return;
  throw new EngineError(
    `The camoufox engine needs Node.js ${MIN_NODE.major}.${MIN_NODE.minor} or later, but this is ${version}`,
  );
}

// The code alone is not enough: a missing dependency of camoufox carries the
// same one, and installing camoufox again would be the wrong advice for it.
function isPackageMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND" &&
    error.message.startsWith("Cannot find package 'camoufox' imported from")
  );
}

async function loadPackage(load: () => Promise<CamoufoxPackage>): Promise<CamoufoxPackage> {
  try {
    return await load();
  } catch (error) {
    throw new EngineError(
      isPackageMissing(error)
        ? `The camoufox package is not installed. Run \`npm install -g ${PACKAGE}\`, then \`camoufox fetch\``
        : `Failed to load the camoufox package: ${errorText(error)}`,
      { cause: error },
    );
  }
}

function installedBrowser(camoufoxPackage: CamoufoxPackage): string {
  try {
    return camoufoxPackage.installedVerStr();
  } catch (error) {
    throw new EngineError(
      `Camoufox's browser is not ready. Run \`camoufox fetch\` to install it: ${errorText(error)}`,
      { cause: error },
    );
  }
}

async function startBrowser(
  camoufoxPackage: CamoufoxPackage,
  headless: boolean,
  os: string,
): Promise<Browser> {
  const version = installedBrowser(camoufoxPackage);
  try {
    return await camoufoxPackage.Camoufox({
      headless,
      os,
      // The bundled uBlock Origin changes pages, which the other engines do not.
      exclude_addons: ["UBO"],
      // Left to choose by itself, Camoufox() downloads a browser (2.4 GB unpacked)
      // when none is installed or the installed one is unsupported. It never
      // downloads one that is named.
      browser: version,
    });
  } catch (error) {
    throw new EngineError(
      `Failed to launch Camoufox ${version}: ${errorText(error)}\n` +
        "If its browser is incomplete or unsupported, run `camoufox fetch`",
      { cause: error },
    );
  }
}

export function createCamoufox(
  load: () => Promise<CamoufoxPackage>,
  host: Host = process,
): BrowserEngine {
  return {
    name: "camoufox",
    supportsHeaded: true,
    canReadPdfBody: true,
    async launch(options: LaunchOptions): Promise<LaunchedBrowser> {
      const os = osName(host.platform);
      requireNode(host.versions.node);
      const camoufoxPackage = await loadPackage(load);
      const browser = await startBrowser(camoufoxPackage, options.headless, os);
      return { browser, close: () => browser.close() };
    },
  };
}

export const camoufox = createCamoufox(() => import("camoufox"));
