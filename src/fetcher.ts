import type { Browser, BrowserContext, BrowserContextOptions, Page, Response } from "playwright-core";
import { toContextProxy } from "./browser.js";
import { getEngine, launchEngine } from "./engines/index.js";
import type { BrowserEngine } from "./engines/types.js";
import { EngineError, HttpStatusError, SelectorError, errorText } from "./errors.js";
import { cleanUpOnInterrupt } from "./interrupt.js";
import { isNavigatingError, isPdfContentType, openPage } from "./navigation.js";
import type { OpenedPage } from "./navigation.js";
import type { FetchResult, PdfFetchResult, ResolvedConfig } from "./types.js";
import { getSessionPath, sessionExists } from "./session.js";

interface BlockingOptions {
  blockImages: boolean;
  blockFonts: boolean;
  blockMedia: boolean;
}

export function buildBlockedResourceTypes(options: BlockingOptions): Set<string> {
  const blocked = new Set<string>();
  if (options.blockImages) blocked.add("image");
  if (options.blockFonts) blocked.add("font");
  if (options.blockMedia) blocked.add("media");
  return blocked;
}

const PDF_MAGIC_BYTES = "%PDF";

/** The response body is not PDF bytes (empty, or e.g. Chromium's PDF viewer HTML). */
export class InvalidPdfDataError extends Error {
  override name = "InvalidPdfDataError";
}

export function validatePdfBuffer(pdfBuffer: Buffer, sourceUrl: string): void {
  if (pdfBuffer.length === 0) {
    throw new InvalidPdfDataError(`Empty PDF response received from ${sourceUrl}`);
  }
  const header = pdfBuffer.subarray(0, PDF_MAGIC_BYTES.length).toString("ascii");
  if (!header.startsWith(PDF_MAGIC_BYTES)) {
    throw new InvalidPdfDataError(
      `Response Content-Type is application/pdf but body is not valid PDF data from ${sourceUrl}`,
    );
  }
}

async function downloadPdf(
  context: BrowserContext,
  url: string,
  pdfUrl: string,
  timeoutMs: number,
): Promise<PdfFetchResult> {
  const apiResponse = await context.request.get(pdfUrl, { timeout: timeoutMs });
  const status = apiResponse.status();
  if (status >= 400) {
    throw new HttpStatusError(`HTTP ${status} received when downloading PDF from ${pdfUrl}`, status);
  }
  const pdfBuffer = Buffer.from(await apiResponse.body());
  const finalUrl = apiResponse.url();
  validatePdfBuffer(pdfBuffer, finalUrl);
  return { kind: "pdf", pdfBuffer, url, finalUrl };
}

/** Returns null when the browser hands out its PDF viewer HTML instead of the PDF. */
async function readPdfBody(response: Response): Promise<Buffer | null> {
  const body = await response.body();
  try {
    validatePdfBuffer(body, response.url());
  } catch (error) {
    if (error instanceof InvalidPdfDataError) return null;
    throw error;
  }
  return body;
}

async function preparePage(
  browser: Browser,
  url: string,
  config: ResolvedConfig,
  sessionsDir: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const contextOptions: BrowserContextOptions = {};
  if (config.proxy !== null) {
    contextOptions.proxy = toContextProxy(config.proxy);
  }

  // Load session if available and not disabled
  if (!config.noSession && sessionExists(url, sessionsDir)) {
    contextOptions.storageState = getSessionPath(url, sessionsDir);
  }

  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();

  // Block specified resource types for faster loading
  const blockedTypes = buildBlockedResourceTypes(config);
  if (blockedTypes.size > 0) {
    await page.route("**/*", async (route) => {
      if (blockedTypes.has(route.request().resourceType())) {
        await route.abort();
      } else {
        await route.continue();
      }
    });
  }
  return { context, page };
}

async function readSelected(page: Page, selector: string): Promise<string> {
  let element;
  try {
    element = await page.$(selector);
  } catch (error) {
    if (isNavigatingError(error)) throw error;
    // The message does not tell a bad selector from a lost page on every engine
    // (Moli only says "DOMException"), so a query known to be valid decides.
    await page.$("html");
    throw new SelectorError(errorText(error), { cause: error });
  }
  if (!element) {
    throw new SelectorError(`Selector not found: ${selector}`);
  }
  return element.innerHTML();
}

async function readPage(
  context: BrowserContext,
  page: Page,
  url: string,
  opened: Extract<OpenedPage, { kind: "page" }>,
  engine: BrowserEngine,
  config: ResolvedConfig,
): Promise<FetchResult> {
  const { response, afterChallenge } = opened;
  const finalUrl = response.url();
  const status = response.status();
  if (status >= 400) {
    throw new HttpStatusError(`HTTP ${status} received from ${finalUrl}`, status);
  }

  if (isPdfContentType(response.headers()["content-type"] ?? "")) {
    const pdfBuffer =
      engine.canReadPdfBody && !afterChallenge ? await readPdfBody(response) : null;
    if (pdfBuffer === null) return downloadPdf(context, url, finalUrl, config.timeout * 1000);
    return { kind: "pdf", pdfBuffer, url, finalUrl };
  }

  const fullHtml = await page.content();
  const html = config.selector ? await readSelected(page, config.selector) : fullHtml;
  return { kind: "html", html, fullHtml, url, finalUrl };
}

/** The page was delivered, so a failing close says nothing about the site. */
function asEngineError(error: unknown): never {
  throw new EngineError(`Failed to close the browser: ${errorText(error)}`, { cause: error });
}

async function fetchWith(
  browser: Browser,
  engine: BrowserEngine,
  url: string,
  config: ResolvedConfig,
  sessionsDir: string,
): Promise<FetchResult> {
  const { context, page } = await preparePage(browser, url, config, sessionsDir).catch(
    (error: unknown) => {
      throw new EngineError(errorText(error), { cause: error });
    },
  );
  const timeoutMs = config.timeout * 1000;
  const opened = await openPage(page, url, { waitUntil: config.waitUntil, timeoutMs });
  const result =
    opened.kind === "download"
      ? await downloadPdf(context, url, opened.url, timeoutMs)
      : await readPage(context, page, url, opened, engine, config);
  await context.close().catch(asEngineError);
  return result;
}

export async function fetchPage(
  url: string,
  config: ResolvedConfig,
  sessionsDir: string,
): Promise<FetchResult> {
  if (!URL.canParse(url)) {
    throw new EngineError(`Invalid URL: ${url}`);
  }
  const engine = getEngine(config.engine);
  const loadResources = !(config.blockImages && config.blockFonts && config.blockMedia);
  const launched = await launchEngine(engine, {
    headless: !config.headed,
    loadResources,
  });

  // A second close() of a closing browser can return before its profile is deleted.
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => (closing ??= launched.close());
  const forget = cleanUpOnInterrupt(close);
  try {
    let result: FetchResult;
    try {
      result = await fetchWith(launched.browser, engine, url, config, sessionsDir);
    } catch (error) {
      // A `finally` would let a failing close() replace the error that says what went wrong.
      await close().catch((closeError: unknown) => {
        console.error(`Error: failed to close the browser: ${errorText(closeError)}`);
      });
      throw error;
    }
    await close().catch(asEngineError);
    return result;
  } finally {
    forget();
  }
}
