import { launch } from "cloakbrowser";
import type { BrowserEngine, LaunchOptions, LaunchedBrowser } from "./types.js";

export const cloakbrowser: BrowserEngine = {
  name: "cloakbrowser",
  supportsHeaded: true,
  canReadPdfBody: true,
  async launch(options: LaunchOptions): Promise<LaunchedBrowser> {
    // Pin the browser binary to the one bundled with the pinned wrapper version.
    // Auto-update could pull a newer free binary that requires a license key.
    process.env.CLOAKBROWSER_AUTO_UPDATE = "false";
    const browser = await launch({ headless: options.headless });
    return { browser, close: () => browser.close() };
  },
};
