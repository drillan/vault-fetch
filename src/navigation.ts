import { setTimeout as delay } from "node:timers/promises";
import type { Download, Page, Response } from "playwright-core";
import { detectChallenge } from "./challenge.js";
import type { ChallengeKind } from "./challenge.js";
import { ChallengeError, errorText } from "./errors.js";
import type { WaitUntilOption } from "./types.js";

const POLL_INTERVAL_MS = 250;
const READ_LIMIT_MS = 2_000;

export type OpenedPage =
  | { kind: "download"; url: string; afterChallenge: boolean }
  | { kind: "page"; response: Response; afterChallenge: boolean };

export interface OpenOptions {
  waitUntil: WaitUntilOption;
  /** 0 means no limit, as in Playwright. */
  timeoutMs: number;
}

type BodyRead = { ok: true; text: string } | { ok: false; error: unknown };

interface Visit {
  page: Page;
  url: string;
  waitUntil: WaitUntilOption;
  /** Milliseconds until the time limit, 0 once it has passed, Infinity without a limit. */
  remaining(): number;
  /** First and latest non-redirect responses to navigations of the main frame. */
  first: Response | null;
  latest: Response | null;
  /** Null unless the first response is HTML. */
  firstBody: Promise<BodyRead> | null;
  download: Download | null;
}

// Matched by name: several copies of playwright-core can be installed side by
// side, so instanceof would miss errors thrown by another copy.
function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

function timeoutError(message: string): Error {
  const error = new Error(message);
  error.name = "TimeoutError";
  return error;
}

export function isNavigatingError(error: unknown): boolean {
  return /page is navigating|Execution context was destroyed/.test(errorText(error));
}

function isHtml(response: Response): boolean {
  return /text\/html|application\/xhtml\+xml/i.test(response.headers()["content-type"] ?? "");
}

export function isPdfContentType(contentType: string): boolean {
  return contentType.toLowerCase().includes("application/pdf");
}

/** Resolves with null when `work` takes longer than `limitMs`. */
async function within<T>(work: Promise<T>, limitMs: number): Promise<T | null> {
  if (limitMs === Infinity) return work;
  const timer = new AbortController();
  try {
    return await Promise.race([work, delay(limitMs, null, { signal: timer.signal })]);
  } finally {
    timer.abort();
  }
}

// Started when the response arrives because Moli evicts large bodies later on.
// The failure is kept as a value: most pages never need this body, and an
// unread rejected promise would end the process.
function readBody(response: Response): Promise<BodyRead> {
  return response.text().then(
    (text) => ({ ok: true, text }),
    (error: unknown) => ({ ok: false, error }),
  );
}

function watch(visit: Visit): () => void {
  const onResponse = (response: Response): void => {
    const request = response.request();
    if (!request.isNavigationRequest() || request.frame() !== visit.page.mainFrame()) return;
    if (response.status() >= 300 && response.status() < 400) return;
    visit.latest = response;
    if (visit.first !== null) return;
    visit.first = response;
    if (isHtml(response)) visit.firstBody = readBody(response);
  };
  const onDownload = (download: Download): void => {
    visit.download = download;
  };
  visit.page.on("response", onResponse);
  visit.page.on("download", onDownload);
  return () => {
    visit.page.off("response", onResponse);
    visit.page.off("download", onDownload);
  };
}

/** Returns null when the page is navigating or does not answer within `limitMs`. */
async function readHtml(page: Page, limitMs: number): Promise<string | null> {
  try {
    return await within(page.content(), limitMs);
  } catch (error) {
    if (isNavigatingError(error)) return null;
    throw error;
  }
}

/** Reads the shown page until it can be read, and returns the check it shows, if any. */
async function readShownCheck(visit: Visit, firstLimitMs: number): Promise<ChallengeKind | null> {
  let html = await readHtml(visit.page, firstLimitMs);
  while (html === null) {
    if (visit.remaining() <= 0) {
      throw timeoutError(`Timed out while reading the page at ${visit.url}`);
    }
    await delay(Math.min(POLL_INTERVAL_MS, visit.remaining()));
    html = await readHtml(visit.page, visit.remaining());
  }
  return detectChallenge(html);
}

/** goto timed out: one look at the page tells a check that never goes idle from a slow page. */
async function throwAfterGotoTimeout(visit: Visit, gotoError: unknown): Promise<never> {
  let html: string | null;
  try {
    html = await within(visit.page.content(), READ_LIMIT_MS);
  } catch {
    // The caller needs the reason the page did not open, not why it could not be inspected.
    throw gotoError;
  }
  const kind = html === null ? null : detectChallenge(html);
  if (kind === null) throw gotoError;
  throw challengeError(visit, kind);
}

function challengeError(visit: Visit, kind: ChallengeKind): ChallengeError {
  return new ChallengeError(visit.url, kind, visit.latest?.status() ?? null);
}

/** Tells a check that cleared while goto was waiting from an ordinary page that moved by itself. */
async function startedWithCheck(visit: Visit): Promise<boolean> {
  if (visit.latest === visit.first || visit.firstBody === null) return false;
  const body = await within(visit.firstBody, Math.max(visit.remaining(), READ_LIMIT_MS));
  if (body === null) {
    throw timeoutError(`Timed out while reading the first page at ${visit.url}`);
  }
  if (!body.ok) {
    throw new Error(
      `The page at ${visit.url} moved on, and its first page could not be read: ${errorText(body.error)}`,
      { cause: body.error },
    );
  }
  return detectChallenge(body.text) !== null;
}

/** Waits until no check is shown. Returns the download if the check leads to one. */
async function waitUntilCleared(visit: Visit, shown: ChallengeKind): Promise<Download | null> {
  let kind = shown;
  for (;;) {
    await delay(Math.min(POLL_INTERVAL_MS, visit.remaining()));
    // Looked at before the page: a check that leads to a download stays on screen.
    if (visit.download !== null) return visit.download;
    if (visit.remaining() <= 0) throw challengeError(visit, kind);
    const html = await readHtml(visit.page, visit.remaining());
    if (html === null) continue;
    const current = detectChallenge(html);
    if (current === null) return null;
    kind = current;
  }
}

async function waitForLoad(visit: Visit): Promise<void> {
  const remaining = visit.remaining();
  // Playwright takes a timeout of 0 as "no limit".
  if (remaining <= 0) {
    throw timeoutError(
      `The bot check cleared, but ${visit.url} did not reach "${visit.waitUntil}" within the timeout`,
    );
  }
  await visit.page.waitForLoadState(visit.waitUntil, {
    timeout: remaining === Infinity ? 0 : remaining,
  });
}

/** Follows a check, and any further check it leads to, to the page or file behind it. */
async function passCheck(visit: Visit, shown: ChallengeKind | null): Promise<OpenedPage> {
  let kind = shown;
  for (;;) {
    if (kind !== null) {
      const download = await waitUntilCleared(visit, kind);
      if (download !== null) {
        return { kind: "download", url: download.url(), afterChallenge: true };
      }
    }
    await waitForLoad(visit);
    kind = await readShownCheck(visit, visit.remaining());
    if (kind !== null) continue;
    if (visit.latest === null) throw new Error(`No response received from ${visit.url}`);
    return { kind: "page", response: visit.latest, afterChallenge: true };
  }
}

async function open(visit: Visit, timeoutMs: number): Promise<OpenedPage> {
  let response: Response | null;
  try {
    response = await visit.page.goto(visit.url, { waitUntil: visit.waitUntil, timeout: timeoutMs });
  } catch (error) {
    // goto throws this when the server sends Content-Disposition: attachment.
    if (errorText(error).includes("Download is starting")) {
      return { kind: "download", url: visit.url, afterChallenge: false };
    }
    if (isTimeoutError(error)) return throwAfterGotoTimeout(visit, error);
    throw error;
  }
  if (response === null) throw new Error(`No response received from ${visit.url}`);

  const asOpened: OpenedPage = { kind: "page", response, afterChallenge: false };
  if (isPdfContentType(response.headers()["content-type"] ?? "")) return asOpened;

  // An ordinary page that finished loading just before the limit must not fail
  // for lack of time to look at it, hence the minimum.
  const shown = await readShownCheck(visit, Math.max(visit.remaining(), READ_LIMIT_MS));
  if (shown === null && !(await startedWithCheck(visit))) return asOpened;
  return passCheck(visit, shown);
}

export async function openPage(page: Page, url: string, options: OpenOptions): Promise<OpenedPage> {
  const deadline = options.timeoutMs === 0 ? Infinity : Date.now() + options.timeoutMs;
  const visit: Visit = {
    page,
    url,
    waitUntil: options.waitUntil,
    remaining: () => Math.max(0, deadline - Date.now()),
    first: null,
    latest: null,
    firstBody: null,
    download: null,
  };
  const unwatch = watch(visit);
  try {
    return await open(visit, options.timeoutMs);
  } finally {
    unwatch();
  }
}
