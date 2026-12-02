import { launch } from "cloakbrowser";
import type { Browser } from "playwright-core";

export interface ContextProxy {
  server: string;
  username?: string;
  password?: string;
}

/**
 * Convert a proxy URL into Playwright's per-context proxy settings.
 *
 * The proxy is applied to the BrowserContext rather than to launch():
 * CloakBrowser 0.6.5 passes an authenticated proxy given to launch() as a
 * Chrome `--proxy-server` flag, which exposes the credentials in the process
 * command line and leaves `context.request` (used for PDF downloads) unproxied.
 */
export function toContextProxy(proxyUrl: string): ContextProxy {
  const parsed = new URL(proxyUrl);
  const server = `${parsed.protocol}//${parsed.host}`;
  if (parsed.username === "") {
    return { server };
  }
  return {
    server,
    username: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
  };
}

export async function launchBrowser(options: { headless: boolean }): Promise<Browser> {
  // Pin the browser binary to the one bundled with the pinned wrapper version.
  // Auto-update could pull a newer free binary that requires a license key.
  process.env.CLOAKBROWSER_AUTO_UPDATE = "false";
  return launch({ headless: options.headless });
}
