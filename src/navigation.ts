import { setTimeout as delay } from "node:timers/promises";
import type { Download, Frame, Page, Response } from "playwright-core";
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

/** A response to a main-frame navigation, which may or may not end up on screen. */
interface Navigation {
  response: Response;
  /** Null when no check can be in it: not HTML, or not the first page. */
  body: Promise<BodyRead> | null;
}

/** A check, and the document it was in. */
interface SeenCheck {
  kind: ChallengeKind;
  document: Navigation | null;
}

interface Visit {
  page: Page;
  url: string;
  waitUntil: WaitUntilOption;
  /** Milliseconds until the time limit, 0 once it has passed, Infinity without a limit. */
  remaining(): number;
  pending: Navigation[];
  /** First and latest documents shown in the main frame. */
  first: Navigation | null;
  latest: Navigation | null;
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

function contentType(response: Response): string {
  return response.headers()["content-type"] ?? "";
}

function isHtml(response: Response): boolean {
  return /text\/html|application\/xhtml\+xml/i.test(contentType(response));
}

export function isPdfContentType(type: string): boolean {
  return type.toLowerCase().includes("application/pdf");
}

function isError(response: Response): boolean {
  return response.status() >= 400;
}

function isRedirect(response: Response): boolean {
  return response.status() >= 300 && response.status() < 400;
}

function withoutHash(url: string): string {
  return url.split("#", 1)[0];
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

// A response alone does not mean the page changed: downloads answer navigations
// too, but stay off screen. framenavigated alone does not either, as it also
// fires for pushState and hash changes. All engines send the response first.
function watch(visit: Visit): () => void {
  const onResponse = (response: Response): void => {
    const request = response.request();
    if (!request.isNavigationRequest() || request.frame() !== visit.page.mainFrame()) return;
    const mayBeRead = visit.first === null && isHtml(response) && !isRedirect(response);
    visit.pending.push({ response, body: mayBeRead ? readBody(response) : null });
  };
  const onNavigated = (frame: Frame): void => {
    if (frame !== visit.page.mainFrame()) return;
    const url = withoutHash(frame.url());
    const shown = visit.pending
      .filter(({ response }) => withoutHash(response.url()) === url)
      .at(-1);
    if (shown === undefined) return;
    visit.pending = [];
    visit.first ??= shown;
    visit.latest = shown;
  };
  const onDownload = (download: Download): void => {
    visit.download = download;
  };
  visit.page.on("response", onResponse);
  visit.page.on("framenavigated", onNavigated);
  visit.page.on("download", onDownload);
  return () => {
    visit.page.off("response", onResponse);
    visit.page.off("framenavigated", onNavigated);
    visit.page.off("download", onDownload);
  };
}

/** Looks at the page on screen once. Returns null when it shows no check. */
async function look(visit: Visit, limitMs: number): Promise<SeenCheck | null | "unreadable"> {
  const document = visit.latest;
  let html: string | null;
  try {
    html = await within(visit.page.content(), limitMs);
  } catch (error) {
    if (isNavigatingError(error)) return "unreadable";
    throw error;
  }
  if (html === null) return "unreadable";
  const kind = detectChallenge(html);
  if (kind === null) return null;
  // The page moved during the read, so it is unknown which document held the check.
  return visit.latest === document ? { kind, document } : "unreadable";
}

async function lookUntilReadable(visit: Visit, firstLimitMs: number): Promise<SeenCheck | null> {
  let seen = await look(visit, firstLimitMs);
  while (seen === "unreadable") {
    if (visit.remaining() <= 0) {
      throw timeoutError(`Timed out while reading the page at ${visit.url}`);
    }
    await delay(Math.min(POLL_INTERVAL_MS, visit.remaining()));
    seen = await look(visit, visit.remaining());
  }
  return seen;
}

function challengeError(visit: Visit, check: SeenCheck): ChallengeError {
  return new ChallengeError(visit.url, check.kind, check.document?.response.status() ?? null);
}

/** The download the check led to. Later pages can start downloads of their own. */
function downloadFromCheck(visit: Visit, check: SeenCheck): OpenedPage | null {
  if (visit.download === null || visit.latest !== check.document) return null;
  return { kind: "download", url: visit.download.url(), afterChallenge: true };
}

/** goto timed out: one look at the page tells a check that never goes idle from a slow page. */
async function afterGotoTimeout(visit: Visit, gotoError: unknown): Promise<OpenedPage> {
  let seen: SeenCheck | null | "unreadable";
  try {
    seen = await look(visit, READ_LIMIT_MS);
  } catch {
    // The caller needs the reason the page did not open, not why it could not be inspected.
    throw gotoError;
  }
  if (seen === null || seen === "unreadable") throw gotoError;
  const download = downloadFromCheck(visit, seen);
  if (download !== null) return download;
  throw challengeError(visit, seen);
}

/**
 * With no check on screen, returns the one the first page held, if any. Its body is
 * consulted only when that changes the outcome, because browsers drop the body
 * of a page that moves on at once, and many ordinary pages do.
 */
async function checkInFirstPage(visit: Visit): Promise<SeenCheck | null> {
  const { first, latest } = visit;
  if (first === null || latest === null || first.body === null) return null;
  const leadsElsewhere =
    latest !== first &&
    (isError(latest.response) || isPdfContentType(contentType(latest.response)));
  if (!isError(first.response) && !leadsElsewhere) return null;

  const body = await within(first.body, READ_LIMIT_MS);
  if (body?.ok) {
    const kind = detectChallenge(body.text);
    return kind === null ? null : { kind, document: first };
  }
  // Without the body it stays what the server said it is: an HTTP error.
  if (isError(first.response)) return null;
  const reason = body === null ? "no answer from the browser" : errorText(body.error);
  throw new Error(
    `The page at ${visit.url} moved on, and its first page could not be read: ${reason}`,
    { cause: body?.error },
  );
}

/**
 * Waits until a new document without a check is shown, or a download starts.
 * Vanished markers alone are not enough: the check may be about to move on,
 * and what is on screen until then is not the article.
 */
async function waitUntilPassed(visit: Visit, seen: SeenCheck): Promise<OpenedPage | null> {
  let check = seen;
  for (;;) {
    await delay(Math.min(POLL_INTERVAL_MS, visit.remaining()));
    const download = downloadFromCheck(visit, check);
    if (download !== null) return download;
    if (visit.remaining() <= 0) throw challengeError(visit, check);
    const now = await look(visit, visit.remaining());
    if (now === null && visit.latest !== check.document) return null;
    if (now !== null && now !== "unreadable") check = now;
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
async function passCheck(visit: Visit, seen: SeenCheck): Promise<OpenedPage> {
  let check: SeenCheck | null = seen;
  while (check !== null) {
    // A check found in the first page may have been passed while goto was waiting.
    if (visit.latest === check.document) {
      const download = await waitUntilPassed(visit, check);
      if (download !== null) return download;
    }
    await waitForLoad(visit);
    check = await lookUntilReadable(visit, visit.remaining());
  }
  if (visit.latest === null) throw new Error(`No response received from ${visit.url}`);
  return { kind: "page", response: visit.latest.response, afterChallenge: true };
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
    if (isTimeoutError(error)) return afterGotoTimeout(visit, error);
    throw error;
  }
  if (response === null) throw new Error(`No response received from ${visit.url}`);

  const asOpened: OpenedPage = { kind: "page", response, afterChallenge: false };
  if (isPdfContentType(contentType(response))) return asOpened;

  // An ordinary page that finished loading just before the limit must not fail
  // for lack of time to look at it, hence the minimum.
  const shown = await lookUntilReadable(visit, Math.max(visit.remaining(), READ_LIMIT_MS));
  const check = shown ?? (await checkInFirstPage(visit));
  return check === null ? asOpened : passCheck(visit, check);
}

export async function openPage(page: Page, url: string, options: OpenOptions): Promise<OpenedPage> {
  const deadline = options.timeoutMs === 0 ? Infinity : Date.now() + options.timeoutMs;
  const visit: Visit = {
    page,
    url,
    waitUntil: options.waitUntil,
    remaining: () => Math.max(0, deadline - Date.now()),
    pending: [],
    first: null,
    latest: null,
    download: null,
  };
  const unwatch = watch(visit);
  try {
    return await open(visit, options.timeoutMs);
  } finally {
    unwatch();
  }
}
