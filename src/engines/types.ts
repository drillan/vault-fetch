import type { Browser } from "playwright-core";

export const ENGINE_NAMES = ["cloakbrowser", "moli", "camoufox"] as const;
export type EngineName = (typeof ENGINE_NAMES)[number];

export interface LaunchOptions {
  headless: boolean;
  loadResources: boolean;
}

export interface LaunchedBrowser {
  browser: Browser;
  close(): Promise<void>;
}

export interface BrowserEngine {
  readonly name: EngineName;
  readonly supportsHeaded: boolean;
  /** When false, a PDF opened as a page is fetched with context.request instead of response.body(). */
  readonly canReadPdfBody: boolean;
  launch(options: LaunchOptions): Promise<LaunchedBrowser>;
}
