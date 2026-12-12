import { EngineError, errorText } from "../errors.js";
import { camoufox } from "./camoufox.js";
import { cloakbrowser } from "./cloakbrowser.js";
import { moli } from "./moli.js";
import { isEngineName } from "./types.js";
import type { BrowserEngine, EngineName, LaunchOptions, LaunchedBrowser } from "./types.js";

const ENGINES: Record<EngineName, BrowserEngine> = { cloakbrowser, moli, camoufox };

export function getEngine(name: EngineName): BrowserEngine {
  if (!isEngineName(name)) throw new EngineError(`Unknown engine: "${String(name)}"`);
  return ENGINES[name];
}

export async function launchEngine(
  engine: BrowserEngine,
  options: LaunchOptions,
): Promise<LaunchedBrowser> {
  if (!options.headless && !engine.supportsHeaded) {
    throw new EngineError(
      `The ${engine.name} engine cannot show a browser window. ` +
        "Remove --headed (or use `login` with another engine), e.g. --engine cloakbrowser.",
    );
  }
  try {
    return await engine.launch(options);
  } catch (error) {
    if (error instanceof EngineError) throw error;
    throw new EngineError(`Failed to launch ${engine.name}: ${errorText(error)}`, { cause: error });
  }
}
