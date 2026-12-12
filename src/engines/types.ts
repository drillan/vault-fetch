import type { Browser } from "playwright-core";

export const ENGINE_NAMES = ["cloakbrowser", "moli", "camoufox"] as const;
export type EngineName = (typeof ENGINE_NAMES)[number];

export function isEngineName(value: unknown): value is EngineName {
  return (ENGINE_NAMES as readonly unknown[]).includes(value);
}

export interface LaunchOptions {
  headless: boolean;
  loadResources: boolean;
}

export interface LaunchedBrowser {
  browser: Browser;
  close: () => Promise<void>;
}

export interface BrowserEngine {
  readonly name: EngineName;
  readonly supportsHeaded: boolean;
  readonly canReadPdfBody: boolean;
  launch(options: LaunchOptions): Promise<LaunchedBrowser>;
}
